import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  resolveSteadfastWebhookToken,
  getCurrentStoreId,
  listWooStores,
} from "../stores/stores.service";
import { matchSteadfastWebhookBooking } from "./steadfast-webhook-match";
import { getWooCommerceWebhookSecret } from "../../config/env";
import { decryptSecret } from "../../utils/crypto";
import { syncOrderStock } from "../products/order-stock.service";
import { createAppError } from "../../middlewares/errorHandler";
import { bookSteadfastForOrder } from "../courier/courier.service";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { notifyEvent } from "../notifications/notifications.service";
import { wooWrite, getOrderById } from "../../utils/woocommerce";
import { runWithStore } from "../../utils/requestContext";
import type { WooOrder } from "../../types";
import { prisma } from "../../prisma";

const orderStoreCache = new Map<number, number>();

// A Woo webhook has no store id. Resolve the owning store (CourierBooking, then
// per-store lookup) so notifications are attributed to the right store.
async function resolveOrderStoreId(orderId: number): Promise<number | null> {
  const cached = orderStoreCache.get(orderId);
  if (cached) return cached;

  const booking = await prisma.courierBooking
    .findFirst({ where: { orderId }, select: { storeId: true } })
    .catch(() => null);
  if (booking?.storeId) {
    orderStoreCache.set(orderId, booking.storeId);
    return booking.storeId;
  }

  const stores = await listWooStores().catch(() => []);
  for (const store of stores) {
    try {
      const found = await runWithStore(store.id, () => getOrderById(orderId));
      if (found) {
        orderStoreCache.set(orderId, store.id);
        return store.id;
      }
    } catch {
      // Try the next store.
    }
  }

  return getCurrentStoreId();
}

function validSignature(payload: string, signature: string, secret: string) {
  const expected = createHmac("sha256", secret)
    .update(payload)
    .digest("base64");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);

  return left.length === right.length && timingSafeEqual(left, right);
}

function validSteadfastSignature(
  payload: string,
  signature: string,
  token: string,
) {
  const provided = signature.trim().replace(/^sha256=/i, "");
  const expected = createHmac("sha256", token).update(payload).digest("hex");
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);

  return left.length === right.length && timingSafeEqual(left, right);
}

function validSteadfastBearerToken(
  authorization: string,
  token: string,
): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1].trim());
  const expected = Buffer.from(token);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

function normalizeDomain(value?: string | null): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
}

async function resolveWooWebhookStore(
  rawBody: string,
  signature: string,
  source: string,
): Promise<number | null> {
  const rows = await prisma.wooCommerceStore
    .findMany({
      where: { status: { not: "disconnected" } },
      select: { storeId: true, domain: true, webhookSecret: true },
    })
    .catch(() => []);

  const candidates = rows
    .map((row) => ({
      storeId: row.storeId,
      domain: normalizeDomain(row.domain),
      secret: decryptSecret(row.webhookSecret),
    }))
    .filter((row) => Boolean(row.secret));

  const envSecret = getWooCommerceWebhookSecret();
  if (candidates.length === 0 && !envSecret) {
    throw createAppError(
      "WooCommerce webhook secret is not configured. Save it in Settings -> Stores.",
      503,
    );
  }

  const sourceDomain = normalizeDomain(source);
  if (sourceDomain) {
    const matched = candidates.find(
      (candidate) =>
        candidate.domain &&
        (sourceDomain === candidate.domain ||
          sourceDomain.endsWith(`.${candidate.domain}`) ||
          candidate.domain.endsWith(`.${sourceDomain}`)),
    );
    if (matched && validSignature(rawBody, signature, matched.secret)) {
      return matched.storeId;
    }
  }

  for (const candidate of candidates) {
    if (validSignature(rawBody, signature, candidate.secret)) {
      return candidate.storeId;
    }
  }

  if (envSecret && validSignature(rawBody, signature, envSecret)) {
    return getCurrentStoreId();
  }

  return null;
}

export async function handleWooWebhook(
  rawBody: string,
  signature: string,
  topic: string,
  deliveryId = "",
  source = "",
) {
  const storeId = await resolveWooWebhookStore(rawBody, signature, source);
  if (!storeId) {
    throw createAppError("Invalid webhook signature.", 401);
  }

  return runWithStore(storeId, () =>
    processWooWebhook(rawBody, topic, deliveryId, storeId),
  );
}

async function processWooWebhook(
  rawBody: string,
  topic: string,
  deliveryId: string,
  resolvedStoreId: number | null,
) {
  let order: WooOrder;
  try {
    order = JSON.parse(rawBody) as WooOrder;
  } catch {
    throw createAppError("Invalid JSON body.", 400);
  }

  if (!["order.created", "order.updated", "order.deleted"].includes(topic)) {
    return { received: true, ignored: true };
  }

  const dedupeKey =
    deliveryId.trim() ||
    createHash("sha256").update(rawBody).digest("hex");

  const duplicate = await prisma.activityLog.findFirst({
    where: { action: "Woo webhook", entityId: dedupeKey },
    select: { id: true },
  });
  if (duplicate) {
    return { received: true, duplicate: true };
  }

  let booking: { booked: boolean; consignmentId?: string; reason?: string } = {
    booked: false,
    reason: "Order is not confirmed.",
  };

  if (topic !== "order.deleted" && order.status === "processing") {
    try {
      booking = await bookSteadfastForOrder(order);
    } catch (error) {
      booking = {
        booked: false,
        reason:
          error instanceof Error ? error.message : "SteadFast booking failed.",
      };
    }
  }

  if (
    order.status === "processing" &&
    !booking.booked &&
    booking.reason &&
    !booking.reason.toLowerCase().includes("already")
  ) {
    await prisma.activityLog.create({
      data: {
        actor: "System",
        action: "Woo auto-book failed",
        entity: "order",
        entityId: String(order.id),
        meta: { detail: booking.reason },
      },
    });
  }

  await prisma.activityLog.create({
    data: {
      actor: "WooCommerce",
      action: "Woo webhook",
      entity: "order",
      entityId: dedupeKey,
      meta: {
        topic,
        orderId: order.id,
        status: order.status,
        booked: booking.booked,
        reason: booking.reason ?? null,
      },
    },
  });

  const storeId =
    resolvedStoreId ?? (await resolveOrderStoreId(order.id));
  const status = String(order.status ?? "");
  // Woo sends order.updated for metadata writes too (ERP writes SteadFast
  // status/meta back to Woo). Notify only when the order status itself moved.
  const snapshotStoreId = storeId ?? 0;
  const previous = await prisma.orderStatusSnapshot
    .findUnique({
      where: { storeId_orderId: { storeId: snapshotStoreId, orderId: order.id } },
      select: { status: true },
    })
    .catch(() => null);
  const statusChanged = previous?.status !== status;
  // Replace old applyOrderStockForStatus with idempotent syncOrderStock so
  // duplicate webhooks, order bumps, upsells, and edits only apply deltas.
  try {
    await syncOrderStock(order, {
      storeId: snapshotStoreId,
      actorName: "System",
      note: `WooCommerce order #${order.number ?? order.id} → ${status}`,
    });
  } catch (error) {
    await prisma.activityLog
      .create({
        data: {
          storeId: storeId ?? null,
          actor: "System",
          action: "stock_sync_failed",
          entity: "order",
          entityId: String(order.id),
          meta: {
            status,
            error:
              error instanceof Error ? error.message : "Stock sync failed.",
          },
        },
      })
      .catch(() => undefined);
  }

  if (statusChanged && status) {
    await prisma.orderStatusSnapshot
      .upsert({
        where: {
          storeId_orderId: { storeId: snapshotStoreId, orderId: order.id },
        },
        update: { status },
        create: { storeId: snapshotStoreId, orderId: order.id, status },
      })
      .catch(() => undefined);
  }

  if (!statusChanged) {
    return { received: true, booking, unchanged: true };
  }

  await recordOrderTimeline({
    orderId: order.id,
    type: "woo",
    actor: "WooCommerce",
    message: `Woo ${topic.replace("order.", "")} — status ${order.status}.`,
  });

  await notifyEvent({
    storeId,
    type: "woo",
    title: `WooCommerce · ${topic.replace("order.", "")}`,
    message: `Order ${order.number ?? order.id} — status ${order.status}.`,
    link: topic === "order.deleted" ? "/orders" : `/orders/${order.id}`,
    eventKey: `woo:${dedupeKey}`,
  });

  return { received: true, booking };
}

export async function handleSteadfastWebhook(
  rawBody: string,
  signature: string,
  idempotencyKey: string,
  authorization = "",
) {
  const token = await resolveSteadfastWebhookToken();
  if (!token) {
    throw createAppError(
      "SteadFast webhook token is not configured. Save it in Settings -> Stores.",
      503,
    );
  }

  const bearerValid = validSteadfastBearerToken(authorization, token);
  const signatureValid =
    Boolean(signature) && validSteadfastSignature(rawBody, signature, token);

  if (!bearerValid && !signatureValid) {
    throw createAppError("Invalid SteadFast webhook authentication.", 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    throw createAppError("Invalid JSON body.", 400);
  }

  const notificationType =
    String(payload.notification_type ?? payload.event ?? "unknown").trim() ||
    "unknown";
  const dedupeKey =
    idempotencyKey.trim() ||
    createHash("sha256").update(rawBody).digest("hex");

  const duplicate = await prisma.activityLog.findFirst({
    where: { action: "SteadFast webhook", entityId: dedupeKey },
    select: { id: true },
  });
  if (duplicate) {
    return { received: true, duplicate: true, notificationType };
  }

  const invoice = String(payload.invoice ?? "").trim();
  const consignmentId = payload.consignment_id
    ? String(payload.consignment_id)
    : payload.cid
      ? String(payload.cid)
      : "";
  const trackingCode = payload.tracking_code
    ? String(payload.tracking_code)
    : "";
  const status = String(
    payload.delivery_status ?? payload.status ?? payload.tracking_status ?? "",
  )
    .trim()
    .toLowerCase();

  let matched = false;
  let matchedBy: "consignmentId" | "trackingCode" | "invoice" | "none" = "none";
  let ambiguousInvoice = false;
  let matchedStoreId: number | null = null;

  if (
    (status || trackingCode || consignmentId) &&
    (consignmentId || trackingCode || invoice)
  ) {
    const selectFields = {
      id: true,
      orderId: true,
      storeId: true,
      consignmentId: true,
      trackingCode: true,
      invoice: true,
    } as const;

    const result = await matchSteadfastWebhookBooking({
      consignmentId,
      trackingCode,
      invoice,
      findByConsignmentId: (cid) =>
        prisma.courierBooking.findMany({
          where: { consignmentId: { equals: cid, mode: "insensitive" } },
          select: selectFields,
          take: 2,
        }),
      findByTrackingCode: (code) =>
        prisma.courierBooking.findMany({
          where: { trackingCode: { equals: code, mode: "insensitive" } },
          select: selectFields,
          take: 2,
        }),
      findByInvoice: (inv) =>
        prisma.courierBooking.findMany({
          where: {
            invoice: { equals: inv, mode: "insensitive" },
            NOT: { status: "failed", consignmentId: null },
          },
          select: selectFields,
          take: 2,
        }),
    });

    matchedBy = result.matchedBy;
    ambiguousInvoice = result.ambiguousInvoice;
    const booking = result.booking;

    if (booking) {
      matched = true;
      matchedStoreId = booking.storeId ?? null;
      await prisma.courierBooking.update({
        where: { id: booking.id },
        data: {
          ...(consignmentId ? { consignmentId } : {}),
          ...(trackingCode ? { trackingCode } : {}),
          ...(status ? { lastStatus: status } : {}),
          lastSyncedAt: new Date(),
        },
      });

      if (booking.orderId && booking.storeId && (status || trackingCode)) {
        try {
          await runWithStore(booking.storeId, () =>
            wooWrite(`/orders/${booking.orderId}`, "PUT", {
              meta_data: [
                ...(status
                  ? [{ key: "_steadfast_status", value: status }]
                  : []),
                ...(trackingCode
                  ? [{ key: "_steadfast_tracking_code", value: trackingCode }]
                  : []),
              ],
            }),
          );
        } catch {
          // The webhook is still valid even if the Woo metadata sync fails.
        }
      }

      if (booking.orderId) {
        await recordOrderTimeline({
          orderId: booking.orderId,
          storeId: booking.storeId ?? null,
          type: "tracking",
          actor: "SteadFast",
          message: `SteadFast ${notificationType.replace(/_/g, " ")}${
            status ? `: ${status}` : ""
          }.`,
        });
        await notifyEvent({
          storeId: booking.storeId ?? null,
          type: "steadfast",
          title: `SteadFast · ${notificationType.replace(/_/g, " ")}`,
          message: `Order ${invoice || booking.orderId} — ${
            status || "updated"
          }.`,
          link: `/orders/${booking.orderId}`,
          eventKey: `sf:${dedupeKey}`,
        });
      }
    }
  }

  await prisma.activityLog.create({
    data: {
      storeId: matchedStoreId,
      actor: "SteadFast",
      action: "SteadFast webhook",
      entity: "courier",
      entityId: dedupeKey,
      meta: {
        notificationType,
        invoice: invoice || null,
        consignmentId: consignmentId || null,
        status: status || null,
        matched,
        matchedBy,
        ambiguousInvoice,
      },
    },
  });

  return { received: true, notificationType, matched, matchedBy, ambiguousInvoice };
}
