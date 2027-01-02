import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { getSteadfastTrackingStatus } from "../../utils/steadfast";
import { normalizeSize } from "../../utils/size-resolver";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import { getOrderById } from "../../utils/woocommerce";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { syncOrderStock } from "../products/order-stock.service";
import { DEFAULT_ERP_STOCK } from "../products/products.stock";
import { syncLowStock } from "../inventory/inventory.service";
import {
  getCurrentStoreId,
  listAccessibleWooStores,
} from "../stores/stores.service";
import { runWithStore } from "../../utils/requestContext";
import {
  buildScanDedupeKey,
  resolveScanBooking,
  type ScanLookupFailure,
  type ScanLookupField,
} from "./scan-code";
import {
  calculateReturnRestockState,
  checkReturnScanEligibility,
  selectReturnScanLines,
  type ReturnLineCandidate,
} from "./return-scan";
import type { DashboardRangeKey } from "../../types";

const DHAKA = "+06:00";

function dhakaKey(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function rangeBounds(range: DashboardRangeKey): { start: Date; end: Date } {
  const today = dhakaKey(0);
  if (range === "today") {
    return {
      start: new Date(`${today}T00:00:00${DHAKA}`),
      end: new Date(`${today}T23:59:59.999${DHAKA}`),
    };
  }
  if (range === "yesterday") {
    const day = dhakaKey(-1);
    return {
      start: new Date(`${day}T00:00:00${DHAKA}`),
      end: new Date(`${day}T23:59:59.999${DHAKA}`),
    };
  }
  const days =
    range === "7days"
      ? 7
      : range === "30days"
        ? 30
        : range === "6months"
          ? 183
          : range === "1year"
            ? 365
            : 3650;
  const startKey = dhakaKey(-(days - 1));
  return {
    start: new Date(`${startKey}T00:00:00${DHAKA}`),
    end: new Date(`${today}T23:59:59.999${DHAKA}`),
  };
}

export interface ScanResultItem {
  productId: number | null;
  size?: string;
  name: string;
  quantity: number;
}

export interface ScanActor {
  id?: string;
  role?: string;
  name?: string;
}

export interface ScanResult {
  scanId: number;
  storeId: number | null;
  storeName: string;
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  orderId: number | null;
  scannedBy: string;
  device: string;
  scannedAt: string;
  returnStatus: string;
  parcelStatus: string;
  items: ScanResultItem[];
  requiresSelection?: boolean;
  candidates?: ReturnLineCandidate[];
}

async function resolveScanStoreScope(actor?: ScanActor): Promise<{
  isAdmin: boolean;
  accessibleIds: number[];
  storeNameById: Map<number, string>;
}> {
  const stores = await prisma.store
    .findMany({ select: { id: true, name: true } })
    .catch(() => []);
  const storeNameById = new Map(stores.map((s) => [s.id, s.name]));
  const isAdmin = actor?.role === "admin";
  if (isAdmin) {
    return {
      isAdmin: true,
      accessibleIds: stores.map((s) => s.id),
      storeNameById,
    };
  }
  if (actor?.id) {
    const accessible = await listAccessibleWooStores(
      actor.id,
      actor.role ?? "staff",
    ).catch(() => []);
    return {
      isAdmin: false,
      accessibleIds: accessible.map((s) => s.id),
      storeNameById,
    };
  }
  const current = await getCurrentStoreId().catch(() => null);
  return {
    isAdmin: false,
    accessibleIds: current ? [current] : [],
    storeNameById,
  };
}

async function logScanLookupFailure(params: {
  storeId: number | null;
  rawCode: string;
  normalizedCode: string;
  reason: string;
  message: string;
  actor: string;
  failures: ScanLookupFailure[];
}) {
  const payload = {
    storeId: params.storeId,
    rawCode: params.rawCode,
    normalizedCode: params.normalizedCode,
    reason: params.reason,
    message: params.message,
    failingLookups: params.failures.map(({ step, query, error }) => ({
      step,
      query,
      error,
    })),
  };
  console.warn("[scan] lookup failed", JSON.stringify(payload));
  await prisma.activityLog
    .create({
      data: {
        storeId: params.storeId,
        actor: params.actor,
        action: "Scan lookup failed",
        entity: "courier",
        entityId: params.normalizedCode || params.rawCode.trim().slice(0, 100),
        meta: payload,
      },
    })
    .catch(() => undefined);
}

export async function scanParcel(input: {
  code: string;
  scannedBy?: string;
  actor?: ScanActor;
  device?: string;
  items?: Array<{ lineItemId: number; quantity: number }>;
}): Promise<ScanResult> {
  const rawCode = String(input.code ?? "");
  const scannedBy = input.scannedBy?.trim() || input.actor?.name?.trim() || "System";
  const device = input.device?.trim() || "Manual";
  const contextStoreId = await getCurrentStoreId().catch(() => null);
  const scopeInfo = await resolveScanStoreScope(input.actor);
  if (!scopeInfo.isAdmin && scopeInfo.accessibleIds.length === 0) {
    throw createAppError(
      "You do not have access to any store for return scanning.",
      403,
    );
  }
  const claimFields = {
    id: true,
    storeId: true,
    consignmentId: true,
    trackingCode: true,
    invoice: true,
    orderId: true,
    lastStatus: true,
  } as const;

  const findLocal = async (
    field: ScanLookupField,
    value: string,
    scope: "current" | "other",
  ) => {
    let storeWhere: Record<string, unknown>;
    if (scope === "other") {
      // Admin already searches every store in "current".
      if (scopeInfo.isAdmin) return null;
      storeWhere =
        scopeInfo.accessibleIds.length > 0
          ? {
              OR: [
                { storeId: { notIn: scopeInfo.accessibleIds } },
                { storeId: null },
              ],
            }
          : {};
    } else {
      // Search ALL stores the user can access (no store switching needed).
      storeWhere = scopeInfo.isAdmin
        ? {}
        : { storeId: { in: scopeInfo.accessibleIds } };
    }
    const fieldWhere =
      field === "consignmentId"
        ? { consignmentId: { equals: value, mode: "insensitive" as const } }
        : field === "trackingCode"
          ? { trackingCode: { equals: value, mode: "insensitive" as const } }
          : { invoice: { equals: value, mode: "insensitive" as const } };
    return prisma.courierBooking
      .findFirst({
        where: { ...storeWhere, ...fieldWhere },
        orderBy: { updatedAt: "desc" },
        select: claimFields,
      })
      .catch(() => null);
  };

  const resolved = await resolveScanBooking({
    rawCode,
    storeId: scopeInfo.isAdmin ? null : (contextStoreId ?? -1),
    findLocal,
    lookupRemote: (mode, value) => getSteadfastTrackingStatus(mode, value),
  });

  if (!resolved.ok) {
    const isAccessRefused = resolved.reason === "another_store";
    const status = isAccessRefused ? 403 : resolved.status;
    const message = isAccessRefused
      ? "You do not have access to this parcel's store. Scan refused."
      : resolved.message;
    if (resolved.reason !== "empty") {
      await logScanLookupFailure({
        storeId: contextStoreId,
        rawCode,
        normalizedCode: resolved.normalizedCode,
        reason: resolved.reason,
        message,
        actor: scannedBy,
        failures: resolved.failures,
      });
    }
    throw createAppError(message, status);
  }

  const { booking, tracking } = resolved;
  const consignmentId = (booking.consignmentId || tracking?.consignmentId || "").trim();
  const trackingCode = (booking.trackingCode || tracking?.trackingCode || "").trim();
  const invoice = (booking.invoice || tracking?.invoice || "").trim();
  const orderId = booking.orderId!;
  // Always take storeId from the found booking for Woo, OrderStockLine, stock, and ScanEvent.
  const storeId = booking.storeId ?? contextStoreId ?? 0;
  const storeName =
    scopeInfo.storeNameById.get(storeId) ||
    (storeId > 0 ? `Store #${storeId}` : "");

  const returnStatus = String(tracking?.returnStatus ?? "").trim().toLowerCase();
  const parcelStatus = String(
    tracking?.deliveryStatus || booking.lastStatus || "",
  )
    .trim()
    .toLowerCase();

  // Block delivered or undispatched parcels before creating any scan event.
  const eligibility = checkReturnScanEligibility(parcelStatus, returnStatus);
  if (!eligibility.allowed) {
    throw createAppError(
      eligibility.message || "This parcel cannot be restocked by scan.",
      409,
    );
  }

  const orderNumber = invoice || String(orderId);
  const dedupeKey = buildScanDedupeKey({
    storeId,
    consignmentId,
    trackingCode,
    invoice: orderNumber,
  });

  const duplicate = await prisma.scanEvent.findFirst({
    where: {
      OR: [
        { dedupeKey },
        ...(consignmentId ? [{ storeId, consignmentId }] : []),
        ...(trackingCode ? [{ storeId, trackingCode }] : []),
      ],
    },
    select: { id: true },
  });
  if (duplicate) {
    throw createAppError(
      "This parcel was already scanned. Nothing was restocked.",
      409,
    );
  }

  // Load order names from the booking's WooCommerce store (best-effort) and ensure OrderStockLine rows exist.
  const order = await runWithStore(
    storeId > 0 ? storeId : undefined,
    () => getOrderById(orderId),
    input.actor?.role,
  ).catch(() => null);
  if (order) {
    const existingCount = await prisma.orderStockLine.count({
      where: { storeId, orderId },
    });
    if (existingCount === 0) {
      await runWithStore(
        storeId > 0 ? storeId : undefined,
        () =>
          syncOrderStock(order, {
            storeId,
            actorName: scannedBy,
            note: `Initialized before return scan for #${order.number ?? orderId}`,
          }),
        input.actor?.role,
      ).catch(() => undefined);
    }
  }
  const nameByLineId = new Map<number, string>();
  const nameByProductId = new Map<number, string>();
  for (const line of order?.line_items ?? []) {
    const n = String(line.name ?? `Product #${line.product_id}`).trim();
    if (line.id) nameByLineId.set(Number(line.id), n);
    if (line.product_id) nameByProductId.set(Number(line.product_id), n);
  }

  const openLines = await prisma.orderStockLine.findMany({
    where: { storeId, orderId, outQty: { gt: 0 } },
    orderBy: { lineItemId: "asc" },
  });

  if (openLines.length === 0) {
    throw createAppError(
      "No out-of-stock units remain for this order. Nothing was restocked.",
      409,
    );
  }

  const candidates: ReturnLineCandidate[] = openLines.map((line) => ({
    lineItemId: line.lineItemId,
    productId: line.productId,
    name:
      nameByLineId.get(line.lineItemId) ||
      nameByProductId.get(line.productId) ||
      `Product #${line.productId}`,
    size: normalizeSize(line.size),
    outQty: line.outQty,
  }));

  const selection = selectReturnScanLines({
    candidates,
    isPartialDelivery: eligibility.isPartialDelivery,
    requestedItems: input.items,
  });

  if (selection.requiresSelection) {
    return {
      scanId: 0,
      storeId: storeId > 0 ? storeId : null,
      storeName,
      consignmentId,
      trackingCode,
      invoice: orderNumber,
      orderId,
      scannedBy,
      device,
      scannedAt: new Date().toISOString(),
      returnStatus,
      parcelStatus,
      items: [],
      requiresSelection: true,
      candidates,
    };
  }

  if (selection.selected.length === 0) {
    throw createAppError("Select at least 1 item and quantity to restock.", 422);
  }

  // Atomic transaction with row locks:
  // ScanEvent + ScanEventItem + ErpProductMeta.stock += n + OrderStockLine (outQty -= n, returnedQty += n) + StockLog
  const postTxAlerts: Array<{
    productId: number;
    size: string;
    productName: string;
    stock: number;
  }> = [];

  let scan: { id: number; scannedAt: Date };
  try {
    scan = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`return-scan:${dedupeKey}`}))`;
        const created = await tx.scanEvent.create({
          data: {
            storeId,
            dedupeKey,
            consignmentId: consignmentId || null,
            trackingCode: trackingCode || null,
            invoice: orderNumber,
            orderId,
            scannedBy,
            device,
            returnStatus: returnStatus || null,
            parcelStatus: parcelStatus || null,
          },
        });

        await tx.scanEventItem.createMany({
          data: selection.selected.map((item) => ({
            scanId: created.id,
            productId: item.productId,
            size: normalizeSize(item.size),
            name: item.name,
            quantity: item.quantity,
          })),
        });

        for (const item of selection.selected) {
          const normalizedSize = normalizeSize(item.size);
          const lockedLines = await tx.$queryRaw<
            Array<{ id: number; outQty: number; returnedQty: number }>
          >`SELECT id, "outQty", "returnedQty" FROM "OrderStockLine" WHERE "storeId" = ${storeId} AND "orderId" = ${orderId} AND "lineItemId" = ${item.lineItemId} FOR UPDATE`;
          const lockedLine = lockedLines[0];
          if (!lockedLine || lockedLine.outQty <= 0) continue;

          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${storeId}:${item.productId}:${normalizedSize}`}))`;
          const metaRows = await tx.$queryRaw<
            Array<{ id: number; size: string; stock: number; cost: number }>
          >`SELECT id, size, stock, cost FROM "ErpProductMeta" WHERE "storeId" = ${storeId} AND "productId" = ${item.productId} FOR UPDATE`;
          const meta = metaRows.find(
            (r) => normalizeSize(r.size) === normalizedSize,
          );
          const before = meta?.stock ?? DEFAULT_ERP_STOCK;
          const restock = calculateReturnRestockState({
            stockBefore: before,
            outQty: lockedLine.outQty,
            returnedQty: lockedLine.returnedQty,
            quantity: item.quantity,
          });
          if (restock.restockQty <= 0) continue;
          const restockQty = restock.restockQty;
          const after = restock.stockAfter;

          if (meta) {
            await tx.erpProductMeta.update({
              where: { id: meta.id },
              data: { stock: after },
            });
          } else {
            await tx.erpProductMeta.create({
              data: {
                storeId,
                productId: item.productId,
                size: normalizedSize,
                stock: after,
                cost: metaRows.find((r) => r.cost > 0)?.cost ?? metaRows[0]?.cost ?? 0,
                source: "auto",
              },
            });
          }

          await tx.orderStockLine.update({
            where: { id: lockedLine.id },
            data: {
              outQty: restock.outQtyAfter,
              returnedQty: restock.returnedQtyAfter,
            },
          });

          await tx.stockLog.create({
            data: {
              storeId,
              productId: item.productId,
              size: normalizedSize,
              productName: item.name,
              type: "return_restock",
              quantity: restockQty,
              beforeQty: before,
              afterQty: after,
              orderId,
              actorName: scannedBy,
              note: `Return scan ${consignmentId || orderNumber} (${device})`,
            },
          });

          postTxAlerts.push({
            productId: item.productId,
            size: normalizedSize,
            productName: item.name,
            stock: after,
          });
        }

        return created;
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "P2002"
    ) {
      throw createAppError(
        "This parcel was already scanned. Nothing was restocked.",
        409,
      );
    }
    throw error;
  }

  for (const alert of postTxAlerts) {
    await syncLowStock({
      storeId,
      productId: alert.productId,
      size: alert.size,
      productName: alert.productName,
      stock: alert.stock,
      threshold: LOW_STOCK_FALLBACK,
    }).catch(() => undefined);
  }

  await recordOrderTimeline({
    orderId,
    storeId,
    type: "restock",
    actor: scannedBy,
    message: `Return scanned (${returnStatus || parcelStatus || "returned"}): ${selection.selected
      .map((i) => `${i.name}${i.size ? ` ${i.size}` : ""} +${i.quantity}`)
      .join(", ")}.`,
  });

  return {
    scanId: scan.id,
    storeId: storeId > 0 ? storeId : null,
    storeName,
    consignmentId,
    trackingCode,
    invoice: orderNumber,
    orderId,
    scannedBy,
    device,
    scannedAt: scan.scannedAt.toISOString(),
    returnStatus,
    parcelStatus,
    items: selection.selected.map((i) => ({
      productId: i.productId,
      size: i.size,
      name: i.name,
      quantity: i.quantity,
    })),
  };
}

export interface ScanHistoryRow {
  id: number;
  storeId: number | null;
  storeName: string;
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  orderId: number | null;
  scannedBy: string;
  device: string;
  returnStatus: string;
  parcelStatus: string;
  scannedAt: string;
  items: ScanResultItem[];
}

export async function listScanHistory(input: {
  q?: string;
  range?: DashboardRangeKey;
  page?: number;
  perPage?: number;
  actor?: ScanActor;
}) {
  const perPage = Math.min(Math.max(input.perPage ?? 20, 1), 50);
  const page = Math.max(input.page ?? 1, 1);
  const range = input.range ?? "today";
  const { start, end } = rangeBounds(range);

  const scopeInfo = await resolveScanStoreScope(input.actor);
  if (!scopeInfo.isAdmin && scopeInfo.accessibleIds.length === 0) {
    return {
      rows: [],
      page: 1,
      perPage,
      totalPages: 1,
      totalResults: 0,
      filters: { q: input.q ?? "", range },
    };
  }

  const events = await prisma.scanEvent.findMany({
    where: {
      scannedAt: { gte: start, lte: end },
      ...(scopeInfo.isAdmin
        ? {}
        : { storeId: { in: scopeInfo.accessibleIds } }),
    },
    orderBy: { scannedAt: "desc" },
    take: 1000,
  });

  const scanIds = events.map((event) => event.id);
  const itemRows = scanIds.length
    ? await prisma.scanEventItem.findMany({
        where: { scanId: { in: scanIds } },
      })
    : [];
  const itemsByScan = new Map<number, ScanResultItem[]>();
  for (const item of itemRows) {
    const list = itemsByScan.get(item.scanId) ?? [];
    list.push({
      productId: item.productId,
      size: normalizeSize(item.size),
      name: item.name,
      quantity: item.quantity,
    });
    itemsByScan.set(item.scanId, list);
  }

  const q = (input.q ?? "").trim().toLowerCase();
  let rows: ScanHistoryRow[] = events.map((event) => ({
    id: event.id,
    storeId: event.storeId,
    storeName:
      (event.storeId ? scopeInfo.storeNameById.get(event.storeId) : undefined) ||
      (event.storeId ? `Store #${event.storeId}` : "—"),
    consignmentId: event.consignmentId ?? "",
    trackingCode: event.trackingCode ?? "",
    invoice: event.invoice ?? "",
    orderId: event.orderId,
    scannedBy: event.scannedBy ?? "System",
    device: event.device ?? "",
    returnStatus: event.returnStatus ?? "",
    parcelStatus: event.parcelStatus ?? "",
    scannedAt: event.scannedAt.toISOString(),
    items: itemsByScan.get(event.id) ?? [],
  }));

  if (q) {
    rows = rows.filter((row) =>
      [
        row.storeName,
        row.invoice,
        row.trackingCode,
        row.consignmentId,
        ...row.items.map((item) => `${item.name} ${item.size ?? ""}`),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const paged = rows.slice((page - 1) * perPage, page * perPage);

  return {
    rows: paged,
    page,
    perPage,
    totalPages,
    totalResults: total,
    filters: { q: input.q ?? "", range },
  };
}
