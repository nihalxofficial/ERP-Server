import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  resolveIntegrationAvailability,
  resolveSteadfastWebhookToken,
  getCurrentStoreId,
  listWooStores,
} from "../stores/stores.service";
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

export async function handleWooWebhook(
  rawBody: string,
  signature: string,
  topic: string,
  deliveryId = "",
) {
  const secret = (await resolveIntegrationAvailability()).webhookSecret;
  if (!secret) {
    throw createAppError("WOOCOMMERCE_WEBHOOK_SECRET is not configured.", 503);
  }

  if (!signature || !validSignature(rawBody, signature, secret)) {
    throw createAppError("Invalid webhook signature.", 401);
  }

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

  const storeId = await resolveOrderStoreId(order.id);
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
) {
  const token = await resolveSteadfastWebhookToken();
  if (!token) {
    throw createAppError("STEADFAST_WEBHOOK_TOKEN is not configured.", 503);
  }

  if (!signature || !validSteadfastSignature(rawBody, signature, token)) {
    throw createAppError("Invalid SteadFast webhook signature.", 401);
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
  ).trim();

  const deliveryEvent = [
    "delivery_status",
    "tracking_update",
    "consignment_update",
    "cancel_request",
  ].includes(notificationType);

  let matched = false;

  if (deliveryEvent && (consignmentId || trackingCode || invoice)) {
    const booking = await prisma.courierBooking.findFirst({
      where: consignmentId
        ? { consignmentId }
        : trackingCode
          ? { trackingCode }
          : { invoice },
      select: { id: true, orderId: true, storeId: true },
    });

    if (booking) {
      matched = true;
      await prisma.courierBooking.update({
        where: { id: booking.id },
        data: {
          ...(consignmentId ? { consignmentId } : {}),
          ...(trackingCode ? { trackingCode } : {}),
          ...(status ? { lastStatus: status } : {}),
          lastSyncedAt: new Date(),
        },
      });

      if (booking.orderId && (status || trackingCode)) {
        try {
          await runWithStore(booking.storeId ?? undefined, () =>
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
      },
    },
  });

  return { received: true, notificationType, matched };
}
