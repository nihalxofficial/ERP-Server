import type { Prisma } from "../../generated/prisma/client";
import { randomUUID } from "node:crypto";
import { getContextRole, runWithStore } from "../../utils/requestContext";
import { getCurrencyDisplay, getStoreTimeZone } from "../../config/env";
import { createAppError } from "../../middlewares/errorHandler";
import {
  getCurrentStoreId,
  listAccessibleWooStores,
  resolveIntegrationAvailability,
  resolveSteadfastPickupAddressId,
} from "../stores/stores.service";
import {
  buildAutoBookInvoice,
  formatInvoiceConflict,
  formatSteadfastPanelDuplicateMessage,
  isSteadfastDuplicateInvoiceError,
  normalizeInvoiceKey,
  type InvoiceConflictResult,
} from "./invoice-uniqueness";
import {
  ACTIVE_BOOKING_STATUSES,
  buildCourierStateWhere,
  classifyBookingState,
  COURIER_BUCKET_LABELS as BUCKET_LABELS,
  isResolvedReturnStatus,
  RECONCILE_FINISHED_STATUSES,
  type CourierBucketKey,
} from "./courier-status";

import { notifyEvent } from "../notifications/notifications.service";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastParcelsByState,
  getSteadfastPoliceStations,
  getSteadfastReturnRequestDetail,
  getSteadfastReturnRequests,
  getSteadfastTrackingStatus,
  splitTrackingStatus,
  steadfastWrite,
} from "../../utils/steadfast";
import { getOrderById, getOrdersPage, wooWrite } from "../../utils/woocommerce";
import { fromPaisa, orderCodCapPaisa, toPaisa } from "../../utils/money";
import {
  lineItemSize,
  orderItemDescription,
  summarizeOrderForCourier,
} from "../../utils/order-meta";
import { normalizeSize } from "../../utils/size-resolver";
import { dateKeyInTimeZone, zonedDayRange } from "../../utils/timezone";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { syncOrderStock } from "../products/order-stock.service";
import type {
  CourierBookingRow,
  CourierBookingsPageData,
  CourierSourceFilter,
  CourierStateFilter,
  DashboardRangeKey,
  SteadfastCreateOrderInput,
  SteadfastCreateOrderResult,
  SteadfastParcelItem,
  SteadfastParcelStateKey,
  SteadfastParcelStates,
  SteadfastPickupRequestInput,
  SteadfastPickupRequestResult,
SteadfastReturnRequestInput,
  SteadfastReturnRequestItem,
  SteadfastTrackingResult,
  SteadfastTrackingStep,
  UnbookedWooOrder,
  WooOrder,
  WooOrderMeta,
} from "../../types";

const CONSIGNMENT_META = "_steadfast_consignment_id";
const TRACKING_META = "_steadfast_tracking_code";
const STATUS_META = "_steadfast_status";

// One SteadFast account serves every store, and SteadFast refuses duplicate
// invoices. Two stores can share an order number, so new bookings carry a
// store prefix (S{storeId}-{orderNumber}). Old plain invoices stay valid for
// tracking/resend/scan lookups of already-booked parcels.


const STATE_LABELS: Record<SteadfastParcelStateKey, string> = {
  in_review: "In Review",
  delivery_processing: "Delivery Processing",
  cod_processing: "COD Processing",
  return_requests: "Return Requests",
};

// SteadFast has no separate "pending" state: an approved parcel still with the
// rider sits in delivery_processing and reports delivery_status "pending".
// Older payloads may omit the status, but the state already means in transit.
function isPendingParcel(item: SteadfastParcelItem): boolean {
  const status = String(item.delivery_status ?? item.status ?? "")
    .trim()
    .toLowerCase();
  return !status || status === "pending";
}

export async function listPendingParcelInvoices(): Promise<string[]> {
  const invoices = new Set<string>();

  for (let page = 1; page <= 10; page += 1) {
    const list = await getSteadfastParcelsByState("delivery_processing", page);
    const data = list.data ?? [];
    for (const item of data) {
      if (!isPendingParcel(item)) continue;
      const invoice = String(item.invoice ?? "").trim();
      if (invoice) invoices.add(invoice);
    }
    if (data.length === 0 || page >= (list.meta?.last_page ?? 1)) break;
  }

  return Array.from(invoices);
}

// One booking flow per order at a time, so two simultaneous resends cannot
// both pass the active-parcel check and book two parcels.
async function withOrderBookingLock<T>(
  orderId: number,
  fn: () => Promise<T>,
): Promise<T> {
  const storeId = (await getCurrentStoreId()) ?? 0;
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`courier-order:${storeId}:${orderId}`}))`;
      return fn();
    },
    { timeout: 60_000 },
  );
}

const EMPTY_STATES: SteadfastParcelStates = {
  in_review: { count: 0, cod_amount: 0 },
  delivery_processing: { count: 0, cod_amount: 0 },
  cod_processing: { count: 0, cod_amount: 0 },
  return_requests: { count: 0 },
};

function metaValue(order: WooOrder, key: string): string {
  const entry = (order.meta_data ?? []).find(
    (item: WooOrderMeta) => item.key === key,
  );
  return entry && entry.value !== undefined && entry.value !== null
    ? String(entry.value)
    : "";
}

function normalizeBdPhone(raw?: string | null): string {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.startsWith("880")) digits = digits.slice(3);
  if (digits.length === 10 && digits.startsWith("1")) digits = `0${digits}`;
  return digits;
}

function isValidBdPhone(phone: string): boolean {
  return /^01\d{9}$/.test(phone);
}

function customerName(order: WooOrder): string {
  const billing = order.billing ?? {};
  const shipping = order.shipping ?? {};
  const name = [
    billing.first_name || shipping.first_name,
    billing.last_name || shipping.last_name,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || billing.company || shipping.company || "Customer";
}

function customerAddress(order: WooOrder): string {
  // Woo always returns both billing and shipping objects; an empty shipping
  // object must not hide the billing address.
  return [
    order.shipping?.address_1 || order.billing?.address_1,
    order.shipping?.address_2 || order.billing?.address_2,
    order.shipping?.city || order.billing?.city,
    order.shipping?.state || order.billing?.state,
    order.shipping?.postcode || order.billing?.postcode,
    order.shipping?.country || order.billing?.country,
  ]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

function parseItemDescription(raw?: string | null): {
  productName: string;
  size: string;
} {
  const description = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!description) return { productName: "", size: "" };
  const match = description.match(/^(.*?)(?:\s*[·|]\s*)?Size:\s*(.+)$/i);
  if (!match) return { productName: description, size: "" };
  return {
    productName: match[1].replace(/[·|]\s*$/, "").trim(),
    size: normalizeSize(match[2]),
  };
}

function mapParcel(
  item: SteadfastParcelItem,
  stateKey: SteadfastParcelStateKey,
): CourierBookingRow {
  const isReturnState = stateKey === "return_requests";
  const parcel = isReturnState && item.consignment ? item.consignment : item;
  const itemInfo = parseItemDescription(
    parcel.item_description ?? item.item_description,
  );
  const parcelNote = String(parcel.note ?? "").trim();
  const returnNote = isReturnState ? String(item.note ?? "").trim() : "";
  const requestedAt = String(
    item.requested_at ?? (isReturnState ? item.created_at : "") ?? "",
  ).trim();
  return {
    consignmentId: String(parcel.consignment_id ?? ""),
    trackingCode: parcel.tracking_code ?? "",
    invoice: parcel.invoice ?? "",
    orderId: null,
    recipientName: parcel.recipient_name ?? "—",
    recipientPhone: parcel.recipient_phone ?? "—",
    recipientAddress: parcel.recipient_address ?? "—",
    codAmount: Number(parcel.cod_amount) || 0,
    status: parcel.delivery_status || parcel.status || stateKey,
    stateLabel: STATE_LABELS[stateKey],
    createdAt: parcel.created_at ?? item.requested_at ?? "",
    note: isReturnState && !item.consignment ? "" : parcelNote,
    ...(isReturnState && item.reason
      ? { returnReason: String(item.reason).trim() }
      : {}),
    ...(returnNote ? { returnNote } : {}),
    ...(requestedAt ? { requestedAt } : {}),
    productName: itemInfo.productName,
    size: itemInfo.size,
  };
}

export async function createReceivedLog(input: {
  consignmentId?: string;
  trackingCode?: string;
  invoice?: string;
  orderId?: number | null;
  receiverName?: string;
  scannedBy?: string;
  scannedById?: string;
  batchId?: string;
  returnCharge?: number;
  stockRestored?: boolean;
  note?: string;
}) {
  const returnCharge = Math.max(0, Number(input.returnCharge) || 0);
  const consignmentId = input.consignmentId?.trim() || null;
  const trackingCode = input.trackingCode?.trim() || null;
  const invoice = input.invoice?.trim() || null;

  if (!consignmentId && !trackingCode) {
    throw createAppError(
      "A consignment ID or tracking code is required to scan a parcel.",
      422,
    );
  }

  const duplicate = await prisma.receivedLog.findFirst({
    where: {
      OR: [
        ...(consignmentId ? [{ consignmentId }] : []),
        ...(trackingCode ? [{ trackingCode }] : []),
      ],
    },
    select: { id: true },
  });

  if (duplicate) {
    throw createAppError("This parcel has already been received.", 409);
  }

  const currentStoreId = await getCurrentStoreId();
  const item = await prisma.$transaction(async (tx) => {
    const created = await tx.receivedLog.create({
      data: {
        storeId: currentStoreId,
        consignmentId,
        trackingCode,
        invoice,
        orderId: input.orderId ?? null,
        receiverName: input.receiverName?.trim() || null,
        scannedBy: input.scannedBy?.trim() || null,
        batchId: input.batchId?.trim() || null,
        returnCharge,
        stockRestored: Boolean(input.stockRestored),
        note: input.note?.trim() || null,
      },
    });

    if (returnCharge > 0) {
      await tx.expense.create({
        data: {
          storeId: currentStoreId,
          date: new Date(),
          category: "Return",
          amount: returnCharge,
          referenceId: invoice || consignmentId || null,
          note: "Return charge from received scan",
          createdBy: input.scannedBy?.trim() || null,
        },
      });
    }

    return created;
  });

  let orderId = input.orderId ?? null;
  if (!orderId) {
    const booking = await prisma.courierBooking
      .findFirst({
        where: {
          ...(currentStoreId ? { storeId: currentStoreId } : {}),
          OR: [
            ...(consignmentId ? [{ consignmentId }] : []),
            ...(trackingCode ? [{ trackingCode }] : []),
            ...(invoice ? [{ invoice }] : []),
          ],
        },
        select: { orderId: true },
      })
      .catch(() => null);
    orderId = booking?.orderId ?? null;
  }

  if (orderId) {
    await recordOrderTimeline({
      orderId,
      storeId: currentStoreId,
      type: input.stockRestored ? "restock" : "received",
      actor: input.scannedBy?.trim() || "System",
      message: `Parcel scanned in${invoice ? ` (${invoice})` : ""}${
        input.stockRestored ? " — stock restored" : ""
      }.`,
    });
  }

  return item;
}

export async function reconcileCourierStatuses(
  batchSize = 30,
  maxTotal = 500,
) {
  const safeBatch = Math.min(Math.max(batchSize, 1), 50);
  const safeMax = Math.min(Math.max(maxTotal, safeBatch), 2000);
  const whereBase: Prisma.CourierBookingWhereInput = {
    consignmentId: { not: null },
    status: { in: ["booked", "linked"] },
    OR: [
      { lastStatus: null },
      {
        lastStatus: {
          notIn: RECONCILE_FINISHED_STATUSES,
          mode: "insensitive",
        },
      },
    ],
  };

  let checked = 0;
  let updated = 0;
  let failed = 0;
  let cursorId = 0;
  let batches = 0;

  while (checked < safeMax) {
    const remaining = safeMax - checked;
    const take = Math.min(safeBatch, remaining);
    const bookings = await prisma.courierBooking.findMany({
      where: {
        ...whereBase,
        ...(cursorId > 0 ? { id: { gt: cursorId } } : {}),
      },
      orderBy: { id: "asc" },
      take,
    });
    if (bookings.length === 0) break;
    batches += 1;
    cursorId = bookings[bookings.length - 1].id;

    for (const booking of bookings) {
      checked += 1;
      try {
        await runWithStore(booking.storeId ?? undefined, async () => {
          const tracking = await getSteadfastTrackingStatus(
            "cid",
            booking.consignmentId!,
            booking.invoice,
          );
          const fullStatus = (tracking.returnStatus || tracking.deliveryStatus)
            .trim()
            .toLowerCase();
          await prisma.courierBooking.updateMany({
            where: { id: booking.id },
            data: {
              ...(booking.bookingUid ? {} : { bookingUid: randomUUID() }),
              lastStatus: fullStatus,
              lastSyncedAt: new Date(),
              trackingCode: tracking.trackingCode ?? booking.trackingCode,
            },
          });

          if (booking.orderId && booking.storeId) {
            await wooWrite(`/orders/${booking.orderId}`, "PUT", {
              meta_data: [
                { key: STATUS_META, value: fullStatus },
                {
                  key: TRACKING_META,
                  value: tracking.trackingCode ?? booking.trackingCode ?? "",
                },
              ],
            });
            if ((booking.lastStatus ?? "") !== (fullStatus ?? "")) {
              await recordOrderTimeline({
                orderId: booking.orderId,
                storeId: booking.storeId,
                type: "tracking",
                actor: "SteadFast",
                message: `SteadFast status: ${fullStatus || "updated"}.`,
              });
            }
          }
        });
        updated += 1;
      } catch {
        failed += 1;
      }
    }

    if (bookings.length < take) break;
  }

  return { checked, updated, failed, batches };
}

interface CourierOrderSummary {
  productName: string;
  size: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: number;
  codKnown: boolean;
  items: Array<{ name: string; size: string; quantity: number }>;
}

function buildCourierOrderSummary(order: WooOrder): CourierOrderSummary {
  const lineItems = (order.line_items ?? [])
    .map((line, index) => ({
      name: String(line.name ?? `Product #${line.product_id}`).trim(),
      size: lineItemSize(
        line,
        order.meta_data,
        (order.line_items ?? []).length,
        index,
      ),
      quantity: Number(line.quantity) || 0,
    }))
    .filter((line) => line.quantity > 0);
  return {
    ...summarizeOrderForCourier(order),
    recipientName: customerName(order),
    recipientPhone: normalizeBdPhone(
      order.billing?.phone || order.shipping?.phone,
    ),
    recipientAddress: customerAddress(order),
    codAmount: fromPaisa(orderCodCapPaisa(order)),
    codKnown: true,
    items: lineItems,
  };
}

function comparableName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function orderMatchesInvoice(
  order: WooOrder,
  invoice: string,
  currentStoreId: number | null,
): boolean {
  const normalized = invoice.trim().toLowerCase();
  if (!normalized) return false;
  const metaInvoice = metaValue(order, "_erp_invoice").trim().toLowerCase();
  if (metaInvoice && metaInvoice === normalized) return true;
  const number = String(order.number ?? "").trim().toLowerCase();
  const id = String(order.id);
  if ((number && number === normalized) || id === normalized) return true;
  const prefixed = /^s(\d+)-(.+)$/i.exec(normalized);
  if (!prefixed) return false;
  const prefixStoreId = Number(prefixed[1]);
  if (currentStoreId !== null && prefixStoreId !== currentStoreId) {
    return false;
  }
  const reference = prefixed[2].trim();
  return (number !== "" && number === reference) || id === reference;
}

function invoiceSearchTerms(invoice: string): string[] {
  const raw = invoice.trim();
  if (!raw) return [];
  const terms = new Set<string>();
  terms.add(raw);
  const withoutHash = raw.replace(/^#/, "").trim();
  if (withoutHash) terms.add(withoutHash);
  const withoutPrefix = raw.replace(/^#?s\d+-/i, "").trim();
  if (withoutPrefix) terms.add(withoutPrefix);
  return Array.from(terms).filter((term) => term.length >= 2);
}

function invoiceOrderReferences(
  invoice: string,
  currentStoreId: number | null,
): Array<{ id: number; exact: boolean }> {
  const raw = invoice.trim().replace(/^#/, "");
  if (!raw) return [];
  const references: Array<{ id: number; exact: boolean }> = [];
  const add = (value: string, exact: boolean) => {
    if (!/^\d+$/.test(value)) return;
    const id = Number(value);
    if (Number.isInteger(id) && id > 0 && !references.some((item) => item.id === id)) {
      references.push({ id, exact });
    }
  };
  if (/^\d+$/.test(raw)) {
    add(raw, true);
    return references;
  }
  const prefixed = /^s(\d+)-(.+)$/i.exec(raw);
  if (prefixed) {
    const prefixStoreId = Number(prefixed[1]);
    if (currentStoreId === null || prefixStoreId === currentStoreId) {
      add(prefixed[2], true);
    }
    return references;
  }
  const leading = /^(\d{2,8})[-_\s]/.exec(raw);
  if (leading) add(leading[1], false);
  return references;
}

function orderMatchesRecipient(
  order: WooOrder,
  row: CourierBookingRow,
): boolean {
  const orderPhone = normalizeBdPhone(
    order.billing?.phone || order.shipping?.phone,
  );
  const rowPhone = normalizeBdPhone(row.recipientPhone);
  if (isValidBdPhone(rowPhone) && orderPhone === rowPhone) return true;
  const orderName = comparableName(customerName(order));
  const rowName = comparableName(row.recipientName ?? "");
  return Boolean(orderName && rowName && orderName === rowName);
}

function closestOrderByDate(
  candidates: WooOrder[],
  row: CourierBookingRow,
  matchWindowMs = 45 * 24 * 60 * 60 * 1000,
): WooOrder | null {
  const rowTime = new Date(row.createdAt).getTime();
  let best: WooOrder | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const order of candidates) {
    const orderTime = new Date(order.date_created).getTime();
    if (Number.isFinite(rowTime) && Number.isFinite(orderTime)) {
      const diff = Math.abs(rowTime - orderTime);
      if (diff > matchWindowMs) continue;
      if (diff < bestDiff) {
        best = order;
        bestDiff = diff;
      }
    } else if (candidates.length === 1) {
      best = order;
    }
  }
  return best;
}

async function findExternalOrderMatch(options: {
  row: CourierBookingRow;
  currentStoreId: number | null;
  searchOrders: (term: string) => Promise<WooOrder[]>;
  lookupOrderIds: (ids: number[]) => Promise<WooOrder[]>;
}): Promise<WooOrder | null> {
  const { row, currentStoreId, searchOrders, lookupOrderIds } = options;
  const invoice = (row.invoice ?? "").trim();
  for (const term of invoiceSearchTerms(invoice)) {
    const orders = await searchOrders(term);
    const exact = orders.find((order) =>
      orderMatchesInvoice(order, invoice, currentStoreId),
    );
    if (exact) return exact;
  }

  const references = invoiceOrderReferences(invoice, currentStoreId);
  if (references.length > 0) {
    const orders = await lookupOrderIds(references.map((item) => item.id));
    const byId = new Map(orders.map((order) => [order.id, order]));
    for (const reference of references) {
      const order = byId.get(reference.id);
      if (!order) continue;
      if (reference.exact || orderMatchesRecipient(order, row)) return order;
    }
  }

  const phone = normalizeBdPhone(row.recipientPhone);
  if (!isValidBdPhone(phone)) return null;
  const orders = await searchOrders(phone);
  const phoneMatches = orders.filter((order) => {
    const orderPhone = normalizeBdPhone(
      order.billing?.phone || order.shipping?.phone,
    );
    return orderPhone === phone;
  });
  if (phoneMatches.length === 0) return null;

  const name = comparableName(row.recipientName ?? "");
  const named = name
    ? phoneMatches.filter(
        (order) => comparableName(customerName(order)) === name,
      )
    : [];
  return closestOrderByDate(named.length > 0 ? named : phoneMatches, row);
}

async function attachOrderInfo(
  rows: CourierBookingRow[],
): Promise<CourierBookingRow[]> {
  if (rows.length === 0) return rows;
  const summaries = new Map<number, CourierOrderSummary>();
  const orderIds = Array.from(
    new Set(
      rows
        .map((row) => row.orderId)
        .filter((id): id is number => typeof id === "number" && id > 0),
    ),
  );
  for (let index = 0; index < orderIds.length; index += 100) {
    const chunk = orderIds.slice(index, index + 100);
    try {
      const { orders } = await getOrdersPage({
        page: 1,
        perPage: 100,
        include: chunk,
        status: "any",
      });
      for (const order of orders) {
        summaries.set(order.id, buildCourierOrderSummary(order));
      }
    } catch {
      // Product/size stays blank when WooCommerce cannot be read.
    }
  }

  const externalMatches = new Map<number, number>();
  const externalRows = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !row.orderId && !(row.productName && row.size));
  if (externalRows.length > 0) {
    let currentStoreId: number | null = null;
    try {
      currentStoreId = await getCurrentStoreId();
    } catch {
      currentStoreId = null;
    }
    const searchCache = new Map<string, Promise<WooOrder[]>>();
    const searchOrders = (term: string): Promise<WooOrder[]> => {
      const key = term.trim().toLowerCase();
      const cached = searchCache.get(key);
      if (cached) return cached;
      const pending = getOrdersPage({
        page: 1,
        perPage: 20,
        status: "any",
        search: term,
      })
        .then(({ orders }) => orders)
        .catch(() => [] as WooOrder[]);
      searchCache.set(key, pending);
      return pending;
    };
    const orderById = new Map<number, WooOrder>();
    const lookupOrderIds = async (ids: number[]): Promise<WooOrder[]> => {
      const missing = Array.from(new Set(ids)).filter(
        (id) => !orderById.has(id),
      );
      if (missing.length > 0) {
        try {
          const { orders } = await getOrdersPage({
            page: 1,
            perPage: Math.min(missing.length, 100),
            include: missing,
            status: "any",
          });
          for (const order of orders) orderById.set(order.id, order);
        } catch {
          // WooCommerce unavailable: leave this row unmatched.
        }
      }
      return ids
        .map((id) => orderById.get(id))
        .filter((order): order is WooOrder => Boolean(order));
    };

    const enrichExternal = async () => {
      for (let start = 0; start < externalRows.length; start += 3) {
        const chunk = externalRows.slice(start, start + 3);
        await Promise.all(
          chunk.map(async ({ row, index }) => {
            const order = await findExternalOrderMatch({
              row,
              currentStoreId,
              searchOrders,
              lookupOrderIds,
            });
            if (!order) return;
            if (!summaries.has(order.id)) {
              summaries.set(order.id, buildCourierOrderSummary(order));
            }
            externalMatches.set(index, order.id);
          }),
        );
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      enrichExternal(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 8000);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  return rows.map((row, index) => {
    const matchedId = externalMatches.get(index);
    const summary = row.orderId
      ? summaries.get(row.orderId)
      : matchedId !== undefined
        ? summaries.get(matchedId)
        : undefined;
    if (!summary) return row;
    return {
      ...row,
      ...(!row.orderId && matchedId !== undefined
        ? { matchedOrderId: matchedId }
        : {}),
      productName: summary.productName || row.productName,
      size: summary.size || row.size,
      items: summary.items.length > 0 ? summary.items : row.items,
      recipientName:
        row.recipientName && row.recipientName !== "—"
          ? row.recipientName
          : summary.recipientName || "—",
      recipientPhone:
        row.recipientPhone && row.recipientPhone !== "—"
          ? row.recipientPhone
          : summary.recipientPhone || "—",
      recipientAddress:
        row.recipientAddress && row.recipientAddress !== "—"
          ? row.recipientAddress
          : summary.recipientAddress || "—",
      codAmount: row.codAmount > 0 ? row.codAmount : summary.codAmount,
      codKnown: row.codKnown || summary.codKnown,
    };
  });
}

async function attachWebhookStatus(
  rows: CourierBookingRow[],
): Promise<CourierBookingRow[]> {
  const consignments = Array.from(
    new Set(rows.map((row) => row.consignmentId).filter(Boolean)),
  );
  const invoices = Array.from(
    new Set(rows.map((row) => row.invoice).filter(Boolean)),
  );
  if (consignments.length === 0 && invoices.length === 0) return rows;

  const storeId = await getCurrentStoreId();
  try {
    const claims = await prisma.courierBooking.findMany({
      where: {
        ...(storeId ? { storeId } : {}),
        OR: [
          ...(consignments.length
            ? [{ consignmentId: { in: consignments } }]
            : []),
          ...(invoices.length ? [{ invoice: { in: invoices } }] : []),
        ],
      },
      select: {
        consignmentId: true,
        invoice: true,
        lastStatus: true,
        orderId: true,
        note: true,
      },
    });

    const byConsignment = new Map(
      claims
        .filter((claim) => claim.consignmentId)
        .map((claim) => [claim.consignmentId as string, claim]),
    );
    const byInvoice = new Map(
      claims.map((claim) => [claim.invoice, claim]),
    );

    const matchedRows = storeId
      ? rows.filter(
          (row) =>
            byConsignment.has(row.consignmentId) ||
            byInvoice.has(row.invoice),
        )
      : rows;

    const enriched = matchedRows.map((row) => {
      const claim =
        byConsignment.get(row.consignmentId) ?? byInvoice.get(row.invoice);
      if (!claim) return row;
      return {
        ...row,
        webhookStatus: claim.lastStatus ?? row.webhookStatus,
        orderId: claim.orderId ?? row.orderId ?? null,
        note: claim.note ?? row.note ?? "",
      };
    });
    return attachOrderInfo(enriched);
  } catch {
    return rows;
  }
}

function shiftDateKey(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function firstDayMonthsAgo(todayKey: string, monthsAgo: number): string {
  const [year, month] = todayKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 - monthsAgo, 1))
    .toISOString()
    .slice(0, 10);
}

interface CourierRangeBounds {
  start: Date;
  end: Date | null;
}

function resolveCourierRangeBounds(
  range: DashboardRangeKey,
): CourierRangeBounds | null {
  if (range === "all") return null;
  const timeZone = getStoreTimeZone();
  const todayKey = dateKeyInTimeZone(new Date(), timeZone);

  if (range === "yesterday") {
    const { start, end } = zonedDayRange(shiftDateKey(todayKey, -1), timeZone);
    return { start, end };
  }

  const startKey =
    range === "today"
      ? todayKey
      : range === "7days"
        ? shiftDateKey(todayKey, -6)
        : range === "30days"
          ? shiftDateKey(todayKey, -29)
          : range === "6months"
            ? firstDayMonthsAgo(todayKey, 5)
            : shiftDateKey(todayKey, -364);

  return { start: zonedDayRange(startKey, timeZone).start, end: null };
}

function inCourierRange(
  createdAt: string,
  bounds: CourierRangeBounds | null,
): boolean {
  if (!bounds) return true;
  const time = new Date(createdAt).getTime();
  if (!Number.isFinite(time)) return true;
  if (time < bounds.start.getTime()) return false;
  if (bounds.end && time > bounds.end.getTime()) return false;
  return true;
}

const COURIER_PAGE_SIZE = 20;

function mapBookingRow(booking: {
  id: number;
  consignmentId: string | null;
  trackingCode: string | null;
  invoice: string;
  orderId: number | null;
  recipientName: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  codAmount: number | null;
  status: string;
  lastStatus: string | null;
  note: string | null;
  returnReason: string | null;
  returnNote: string | null;
  requestedAt: Date | null;
  createdAt: Date;
}): CourierBookingRow {
  const { bucket } = classifyBookingState(booking);
  return {
    id: booking.id,
    consignmentId: booking.consignmentId ?? "",
    trackingCode: booking.trackingCode ?? "",
    invoice: booking.invoice ?? "",
    orderId: booking.orderId ?? null,
    recipientName: booking.recipientName ?? "—",
    recipientPhone: booking.recipientPhone ?? "—",
    recipientAddress: booking.recipientAddress ?? "—",
    codAmount: Number(booking.codAmount) || 0,
    codKnown: booking.codAmount !== null && booking.codAmount !== undefined,
    status: booking.lastStatus || booking.status || bucket,
    stateLabel: BUCKET_LABELS[bucket],
    createdAt: booking.createdAt.toISOString(),
    ...(booking.lastStatus ? { webhookStatus: booking.lastStatus } : {}),
    note: booking.note ?? "",
    ...(booking.returnReason ? { returnReason: booking.returnReason } : {}),
    ...(booking.returnNote ? { returnNote: booking.returnNote } : {}),
    ...(booking.requestedAt
      ? { requestedAt: booking.requestedAt.toISOString() }
      : {}),
    productName: "",
    size: "",
  };
}

function buildCourierBaseWhere(
  storeId: number | null,
  rangeBounds: CourierRangeBounds | null,
): Prisma.CourierBookingWhereInput {
  return {
    ...(storeId ? { storeId } : {}),
    status: { in: ACTIVE_BOOKING_STATUSES },
    ...(rangeBounds
      ? {
          createdAt: {
            gte: rangeBounds.start,
            ...(rangeBounds.end ? { lte: rangeBounds.end } : {}),
          },
        }
      : {}),
  };
}

interface LiveParcelEntry {
  item: SteadfastParcelItem;
  state: SteadfastParcelStateKey;
}

const LIVE_PARCEL_STATES: SteadfastParcelStateKey[] = [
  "in_review",
  "delivery_processing",
  "cod_processing",
  "return_requests",
];
const LIVE_PARCEL_CACHE_MS = 45_000;
const LIVE_PARCEL_MAX_PAGES = 50;
let liveParcelCache: { at: number; entries: LiveParcelEntry[] } | null = null;
let liveParcelInFlight: Promise<LiveParcelEntry[]> | null = null;

export function clearLiveParcelCache(): void {
  liveParcelCache = null;
}

async function loadLiveSteadfastParcels(): Promise<LiveParcelEntry[]> {
  if (liveParcelCache && Date.now() - liveParcelCache.at < LIVE_PARCEL_CACHE_MS) {
    return liveParcelCache.entries;
  }
  if (liveParcelInFlight) return liveParcelInFlight;

  const request = (async () => {
    const entries: LiveParcelEntry[] = [];
    for (const state of LIVE_PARCEL_STATES) {
      const first = await getSteadfastParcelsByState(state, 1);
      const firstRows = first.data ?? [];
      for (const item of firstRows) entries.push({ item, state });

      const lastPage = Math.min(
        first.meta?.last_page ?? 1,
        LIVE_PARCEL_MAX_PAGES,
      );
      if (firstRows.length === 0 || lastPage <= 1) continue;

      // Fetch pages 2..last in small parallel batches to keep the first load
      // fast without hammering the SteadFast API.
      for (let start = 2; start <= lastPage; start += 4) {
        const pages: Promise<Awaited<ReturnType<typeof getSteadfastParcelsByState>>>[] = [];
        for (let page = start; page < Math.min(start + 4, lastPage + 1); page += 1) {
          pages.push(getSteadfastParcelsByState(state, page));
        }
        const lists = await Promise.all(pages);
        for (const list of lists) {
          for (const item of list.data ?? []) entries.push({ item, state });
        }
      }
    }
    liveParcelCache = { at: Date.now(), entries };
    return entries;
  })();

  liveParcelInFlight = request;
  try {
    return await request;
  } finally {
    if (liveParcelInFlight === request) liveParcelInFlight = null;
  }
}

function isPlaceholder(value?: string | null): boolean {
  const text = String(value ?? "").trim();
  return !text || text === "—" || text === "â€”";
}

interface CombinedCourierRow {
  row: CourierBookingRow;
  bucket: CourierBucketKey;
  isPending: boolean;
  createdAtMs: number;
}

function liveStateBucket(
  state: SteadfastParcelStateKey,
  status: string,
  webhookStatus?: string,
): { bucket: CourierBucketKey; isPending: boolean } {
  if (state === "return_requests") return { bucket: "return_requests", isPending: false };
  const normalized = status.trim().toLowerCase();
  const webhook = (webhookStatus ?? "").trim().toLowerCase();
  if (normalized === "exceptional" || webhook === "exceptional") {
    return { bucket: "exceptional", isPending: false };
  }
  if (normalized === "hold" || webhook === "hold") {
    return { bucket: "hold", isPending: false };
  }
  if (state === "cod_processing") return { bucket: "cod_processing", isPending: false };
  if (state === "in_review") return { bucket: "in_review", isPending: false };
  return {
    bucket: "delivery_processing",
    isPending: !normalized || normalized === "pending",
  };
}

function matchesCourierFilter(
  entry: CombinedCourierRow,
  filter: CourierStateFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "pending") {
    return entry.bucket === "delivery_processing" && entry.isPending;
  }
  return entry.bucket === filter;
}

function matchesCourierSource(
  entry: CombinedCourierRow,
  source: CourierSourceFilter,
): boolean {
  if (source === "all") return true;
  return source === "external"
    ? Boolean(entry.row.isExternal)
    : !entry.row.isExternal;
}

function combinedFromLive(
  entries: LiveParcelEntry[],
  dbRows: Awaited<ReturnType<typeof prisma.courierBooking.findMany>>,
  includeExternal: boolean,
): CombinedCourierRow[] {
  const dbByConsignment = new Map<string, (typeof dbRows)[number]>();
  const dbByInvoice = new Map<string, (typeof dbRows)[number]>();
  for (const dbRow of dbRows) {
    const cid = (dbRow.consignmentId ?? "").trim();
    if (cid) dbByConsignment.set(cid, dbRow);
    const invoiceKey = normalizeInvoiceKey(dbRow.invoice ?? "");
    if (invoiceKey) dbByInvoice.set(invoiceKey, dbRow);
  }

  const matchedIds = new Set<number>();
  const combined: CombinedCourierRow[] = [];

  for (const { item, state } of entries) {
    const liveRow = mapParcel(item, state);
    const cid = (liveRow.consignmentId || "").trim();
    const invoiceKey = normalizeInvoiceKey(liveRow.invoice || "");
    const dbRow =
      (cid ? dbByConsignment.get(cid) : undefined) ??
      (invoiceKey ? dbByInvoice.get(invoiceKey) : undefined);
    if (!dbRow && !includeExternal) continue;
    if (dbRow) matchedIds.add(dbRow.id);
    const dbMapped = dbRow ? mapBookingRow(dbRow) : null;

    const row: CourierBookingRow = {
      ...liveRow,
      ...(dbRow ? { id: dbRow.id, orderId: dbRow.orderId } : { orderId: null }),
      isExternal: !dbRow,
      recipientName: !isPlaceholder(liveRow.recipientName)
        ? liveRow.recipientName
        : dbMapped && !isPlaceholder(dbMapped.recipientName)
          ? dbMapped.recipientName
          : liveRow.recipientName,
      recipientPhone: !isPlaceholder(liveRow.recipientPhone)
        ? liveRow.recipientPhone
        : dbMapped && !isPlaceholder(dbMapped.recipientPhone)
          ? dbMapped.recipientPhone
          : liveRow.recipientPhone,
      recipientAddress: !isPlaceholder(liveRow.recipientAddress)
        ? liveRow.recipientAddress
        : dbMapped && !isPlaceholder(dbMapped.recipientAddress)
          ? dbMapped.recipientAddress
          : liveRow.recipientAddress,
      codAmount: liveRow.codAmount > 0 ? liveRow.codAmount : dbMapped?.codAmount ?? 0,
      createdAt: liveRow.createdAt || dbMapped?.createdAt || "",
      note: dbRow?.note ?? liveRow.note ?? "",
      ...(dbRow?.lastStatus ? { webhookStatus: dbRow.lastStatus } : {}),
      ...(dbRow?.returnReason ? { returnReason: dbRow.returnReason } : {}),
      ...(dbRow?.returnNote ? { returnNote: dbRow.returnNote } : {}),
      ...(dbRow?.requestedAt ? { requestedAt: dbRow.requestedAt.toISOString() } : {}),
    };
    const stateInfo = liveStateBucket(state, row.status, row.webhookStatus);
    combined.push({
      row,
      bucket: stateInfo.bucket,
      isPending: stateInfo.isPending,
      createdAtMs: new Date(row.createdAt).getTime() || 0,
    });
  }

  // Keep unlinked ERP bookings that do not have a consignment yet (e.g. a
  // pending booking or a manual-link row) alongside the live parcel list.
  for (const dbRow of dbRows) {
    if (matchedIds.has(dbRow.id)) continue;
    const hasConsignment = Boolean((dbRow.consignmentId ?? "").trim());
    if (hasConsignment && dbRow.status !== "manual_link") continue;
    const mapped = mapBookingRow(dbRow);
    const stateInfo = classifyBookingState(dbRow);
    combined.push({
      row: { ...mapped, isExternal: false },
      bucket: stateInfo.bucket,
      isPending: stateInfo.isPending,
      createdAtMs: dbRow.createdAt.getTime(),
    });
  }

  return combined;
}

function combinedFromDb(
  dbRows: Awaited<ReturnType<typeof prisma.courierBooking.findMany>>,
): CombinedCourierRow[] {
  return dbRows.map((dbRow) => {
    const stateInfo = classifyBookingState(dbRow);
    return {
      row: { ...mapBookingRow(dbRow), isExternal: false },
      bucket: stateInfo.bucket,
      isPending: stateInfo.isPending,
      createdAtMs: dbRow.createdAt.getTime(),
    };
  });
}

function matchesCourierSearch(row: CourierBookingRow, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [
    row.consignmentId,
    row.trackingCode,
    row.invoice,
    row.recipientName,
    row.recipientPhone,
    row.recipientAddress,
    row.orderId ? String(row.orderId) : "",
    row.matchedOrderId ? String(row.matchedOrderId) : "",
    row.note ?? "",
    row.productName ?? "",
    row.stateLabel,
  ].some((value) => String(value ?? "").toLowerCase().includes(needle));
}

function sortCombinedRows(
  rows: CombinedCourierRow[],
  sort: string,
): CombinedCourierRow[] {
  const sorted = [...rows];
  switch (sort) {
    case "oldest":
      sorted.sort((left, right) => left.createdAtMs - right.createdAtMs);
      break;
    case "invoice":
      sorted.sort((left, right) =>
        String(left.row.invoice || "").localeCompare(String(right.row.invoice || "")),
      );
      break;
    case "recipient":
      sorted.sort((left, right) =>
        String(left.row.recipientName || "").localeCompare(
          String(right.row.recipientName || ""),
        ),
      );
      break;
    case "cod-high":
      sorted.sort((left, right) => right.row.codAmount - left.row.codAmount);
      break;
    case "cod-low":
      sorted.sort((left, right) => left.row.codAmount - right.row.codAmount);
      break;
    default:
      sorted.sort((left, right) => right.createdAtMs - left.createdAtMs);
  }
  return sorted;
}

async function loadMergedCourierEntries(
  storeId: number | null,
  rangeBounds: CourierRangeBounds | null,
): Promise<{ entries: CombinedCourierRow[]; liveOk: boolean }> {
  const dbRows = await prisma.courierBooking.findMany({
    where: buildCourierBaseWhere(storeId, rangeBounds),
    orderBy: { createdAt: "desc" },
  });
  const liveResult = await loadLiveSteadfastParcels()
    .then((entries) => ({ ok: true as const, entries }))
    .catch(() => ({ ok: false as const, entries: [] as LiveParcelEntry[] }));
  const includeExternal = getContextRole() === "admin";
  const combined = liveResult.ok
    ? combinedFromLive(liveResult.entries, dbRows, includeExternal)
    : combinedFromDb(dbRows);
  const entries = combined
    .filter((entry) => inCourierRange(entry.row.createdAt, rangeBounds))
    .sort((left, right) => right.createdAtMs - left.createdAtMs);
  return { entries, liveOk: liveResult.ok };
}

export async function getCourierBookingsData(
  filter: CourierStateFilter = "all",
  page = 1,
  range: DashboardRangeKey = "all",
  search = "",
  sort = "newest",
  source: CourierSourceFilter = "all",
): Promise<CourierBookingsPageData> {
  const { currencySymbol } = getCurrencyDisplay();
  const warnings: string[] = [];
  const storeId = await getCurrentStoreId();
  const rangeBounds = resolveCourierRangeBounds(range);
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;

  const [balanceResult, merged] = await Promise.all([
    getSteadfastBalance().catch(() => {
      warnings.push("SteadFast balance could not be loaded.");
      return null;
    }),
    loadMergedCourierEntries(storeId, rangeBounds),
  ]);
  if (!merged.liveOk) {
    warnings.push(
      "Live SteadFast parcel list could not be loaded; showing ERP bookings.",
    );
  }

  const ranged = merged.entries;
  const states: SteadfastParcelStates = {
    in_review: { count: 0, cod_amount: 0 },
    delivery_processing: { count: 0, cod_amount: 0 },
    cod_processing: { count: 0, cod_amount: 0 },
    return_requests: { count: 0 },
  };
  for (const entry of ranged) {
    const cod = Math.max(0, Number(entry.row.codAmount) || 0);
    if (entry.bucket === "return_requests") {
      states.return_requests.count += 1;
    } else if (
      entry.bucket === "in_review" ||
      entry.bucket === "delivery_processing" ||
      entry.bucket === "cod_processing"
    ) {
      states[entry.bucket].count += 1;
      states[entry.bucket].cod_amount += cod;
    }
  }

  const searched = search.trim()
    ? ranged.filter((entry) => matchesCourierSearch(entry.row, search))
    : ranged;
  const sourced = searched.filter((entry) =>
    matchesCourierSource(entry, source),
  );
  const filtered = sourced.filter((entry) =>
    matchesCourierFilter(entry, filter),
  );
  const sorted = sortCombinedRows(filtered, sort);
  const totalResults = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalResults / COURIER_PAGE_SIZE));
  const displayPage = Math.min(safePage, totalPages);
  const pageRows = sorted
    .slice((displayPage - 1) * COURIER_PAGE_SIZE, displayPage * COURIER_PAGE_SIZE)
    .map((entry) => entry.row);
  const bookings = await attachOrderInfo(pageRows);

  return {
    balance: balanceResult,
    states,
    bookings,
    filter,
    source,
    range,
    search,
    sort,
    page: displayPage,
    totalPages,
    totalResults,
    currencySymbol,
    warnings,
  };
}

// All parcels matching the courier page filter from our CourierBooking DB
// (same store, date range, and state filter as the table and stat cards).
export async function linkCourierBookingByConsignment(
  bookingId: number,
  consignmentId: string,
  actor?: string,
) {
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    throw createAppError("Booking ID is invalid.", 422);
  }
  const cid = consignmentId.trim();
  if (!cid) {
    throw createAppError("Consignment ID is required.", 422);
  }

  const storeId = await getCurrentStoreId();
  const booking = await prisma.courierBooking.findFirst({
    where: {
      id: bookingId,
      ...(storeId ? { storeId } : {}),
    },
  });
  if (!booking) {
    throw createAppError("Courier booking not found for this store.", 404);
  }

  const otherStore = await prisma.courierBooking.findFirst({
    where: {
      consignmentId: cid,
      ...(booking.storeId !== null ? { storeId: { not: booking.storeId } } : {}),
    },
    select: { id: true, storeId: true },
  });
  if (otherStore) {
    throw createAppError(
      `Consignment ${cid} is already linked to another store (#${otherStore.storeId ?? "unknown"}).`,
      409,
    );
  }

  const live = await getSteadfastTrackingStatus("cid", cid, booking.invoice);
  const fullStatus = (live.returnStatus || live.deliveryStatus)
    .trim()
    .toLowerCase();

  const updated = await prisma.courierBooking.update({
    where: { id: booking.id },
    data: {
      status: "linked",
      consignmentId: cid,
      trackingCode: live.trackingCode ?? booking.trackingCode ?? null,
      lastStatus: fullStatus,
      lastSyncedAt: new Date(),
      error: null,
    },
  });

  if (booking.orderId) {
    await wooWrite(`/orders/${booking.orderId}`, "PUT", {
      meta_data: [
        { key: CONSIGNMENT_META, value: cid },
        {
          key: TRACKING_META,
          value: live.trackingCode ?? booking.trackingCode ?? "",
        },
        { key: STATUS_META, value: fullStatus },
      ],
    }).catch(() => undefined);

    await recordOrderTimeline({
      orderId: booking.orderId,
      storeId: booking.storeId ?? null,
      type: "booking",
      actor: actor || "Admin",
      message: `Parcel manually linked (${cid}).`,
    });
  }

  return mapBookingRow(updated);
}

export async function getCourierLabelsData(
  filter: CourierStateFilter = "all",
  range: DashboardRangeKey = "all",
  search = "",
  sort = "newest",
  source: CourierSourceFilter = "all",
): Promise<{
  bookings: CourierBookingRow[];
  totalResults: number;
  currencySymbol: string;
  warnings: string[];
}> {
  const { currencySymbol } = getCurrencyDisplay();
  const warnings: string[] = [];
  const storeId = await getCurrentStoreId();
  const rangeBounds = resolveCourierRangeBounds(range);
  const merged = await loadMergedCourierEntries(storeId, rangeBounds);
  if (!merged.liveOk) {
    warnings.push(
      "Live SteadFast parcel list could not be loaded; showing ERP bookings.",
    );
  }
  const searched = search.trim()
    ? merged.entries.filter((entry) => matchesCourierSearch(entry.row, search))
    : merged.entries;
  const sourced = searched.filter((entry) =>
    matchesCourierSource(entry, source),
  );
  const filtered = sourced.filter((entry) =>
    matchesCourierFilter(entry, filter),
  );
  const sorted = sortCombinedRows(filtered, sort);
  const unbookedCount = sorted.filter(
    (entry) => !entry.row.consignmentId?.trim(),
  ).length;
  if (unbookedCount > 0) {
    warnings.push(
      `Skipped ${unbookedCount} unbooked parcel${unbookedCount === 1 ? "" : "s"} without a consignment ID.`,
    );
  }
  const bookedRows = sorted.filter((entry) =>
    Boolean(entry.row.consignmentId?.trim()),
  );
  const bookings = await attachOrderInfo(bookedRows.map((entry) => entry.row));
  return {
    bookings,
    totalResults: bookings.length,
    currencySymbol,
    warnings,
  };
}

const NON_ACTIVE_DUPLICATE_STATUSES = new Set([
  "cancelled",
  "canceled",
  "failed",
  "refunded",
  "trash",
]);

function duplicateCustomerKey(order: WooOrder): string {
  const phone = normalizeBdPhone(order.billing?.phone || order.shipping?.phone);
  if (phone) return `p:${phone}`;
  const email = String(order.billing?.email ?? "").trim().toLowerCase();
  if (email) return `e:${email}`;
  const name = customerName(order).trim().toLowerCase().replace(/\s+/g, " ");
  return name && name !== "customer" ? `n:${name}` : "";
}

function duplicateProductKeys(order: WooOrder): string[] {
  const keys = new Set<string>();
  for (const item of order.line_items ?? []) {
    const raw = String(item.name || item.sku || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (raw) keys.add(raw);
  }
  return Array.from(keys);
}

export async function findRecentDuplicateCounts(
  targetOrders: WooOrder[],
): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  if (targetOrders.length === 0) return counts;

  const windowStartMs = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const recentTargets = targetOrders.filter((order) => {
    const ts = new Date(order.date_created).getTime();
    return (
      Number.isFinite(ts) &&
      ts >= windowStartMs &&
      !NON_ACTIVE_DUPLICATE_STATUSES.has(
        String(order.status ?? "").toLowerCase(),
      )
    );
  });
  if (recentTargets.length === 0) return counts;

  const windowOrders = new Map<number, WooOrder>();
  for (const order of recentTargets) {
    windowOrders.set(order.id, order);
  }
  try {
    const afterIso = new Date(windowStartMs).toISOString();
    for (let page = 1; page <= 3; page++) {
      const { orders: recent } = await getOrdersPage({
        page,
        perPage: 100,
        status: "any",
        after: afterIso,
      });
      for (const order of recent) {
        if (
          !NON_ACTIVE_DUPLICATE_STATUSES.has(
            String(order.status ?? "").toLowerCase(),
          )
        ) {
          windowOrders.set(order.id, order);
        }
      }
      if (recent.length < 100) break;
    }
  } catch {
    // Fall back to comparing among the loaded target orders.
  }

  const byCustomerProduct = new Map<string, Set<number>>();
  for (const order of windowOrders.values()) {
    const cKey = duplicateCustomerKey(order);
    if (!cKey) continue;
    for (const pKey of duplicateProductKeys(order)) {
      const mapKey = `${cKey}||${pKey}`;
      const ids = byCustomerProduct.get(mapKey) ?? new Set<number>();
      ids.add(order.id);
      byCustomerProduct.set(mapKey, ids);
    }
  }

  for (const order of recentTargets) {
    const cKey = duplicateCustomerKey(order);
    if (!cKey) continue;
    const matchedIds = new Set<number>();
    for (const pKey of duplicateProductKeys(order)) {
      const ids = byCustomerProduct.get(`${cKey}||${pKey}`);
      if (ids && ids.size > 1) {
        for (const matchedId of ids) {
          if (matchedId !== order.id) matchedIds.add(matchedId);
        }
      }
    }
    if (matchedIds.size > 0) {
      counts.set(order.id, matchedIds.size);
    }
  }

  return counts;
}

export async function getUnbookedWooOrders(): Promise<UnbookedWooOrder[]> {
  const availability = await resolveIntegrationAvailability();
  if (!availability.wooConfigured) return [];

  const perPage = 100;
  const maxPages = 10;
  const maxResults = 500;
  const results: UnbookedWooOrder[] = [];
  const rawOrdersById = new Map<number, WooOrder>();

  try {
    for (let page = 1; page <= maxPages; page++) {
      const { orders } = await getOrdersPage({
        page,
        perPage,
        status: "processing",
      });
      if (orders.length === 0) break;

      const storeId = await getCurrentStoreId();
      const orderIds = orders.map((order) => order.id);
      const bookedClaims = orderIds.length
        ? await prisma.courierBooking.findMany({
            where: {
              orderId: { in: orderIds },
              ...(storeId ? { storeId } : {}),
              consignmentId: { not: null },
            },
            select: { orderId: true },
          })
        : [];
      const bookedOrderIds = new Set(
        bookedClaims.map((claim) => claim.orderId).filter((id): id is number => id !== null),
      );

      for (const order of orders) {
        if (results.length >= maxResults) break;

        const invoice = metaValue(order, "_erp_invoice") || order.number || String(order.id);
        if (metaValue(order, CONSIGNMENT_META)) continue;
        if (metaValue(order, "steadfast_consignment_id")) continue;
        if (bookedOrderIds.has(order.id)) continue;

        rawOrdersById.set(order.id, order);
        results.push({
          id: order.id,
          number: invoice,
          customerName: customerName(order),
          phone: normalizeBdPhone(order.billing?.phone || order.shipping?.phone),
          address: customerAddress(order),
          codAmount: fromPaisa(orderCodCapPaisa(order)),
          dateCreated: order.date_created,
        });
      }

      if (results.length >= maxResults) break;
      if (orders.length < perPage) break;
    }

    if (results.length > 0) {
      const dupCounts = await findRecentDuplicateCounts(
        Array.from(rawOrdersById.values()),
      );
      for (const row of results) {
        const count = dupCounts.get(row.id);
        if (count) {
          row.isDuplicate = true;
          row.duplicateCount = count;
        }
      }
    }

    return results;
  } catch {
    return [];
  }
}

async function enrichTrackingIdentity(
  result: SteadfastTrackingResult,
  mode: "cid" | "invoice" | "tracking",
  query: string,
): Promise<SteadfastTrackingResult> {
  if (result.consignmentId && result.trackingCode && result.invoice) {
    return result;
  }
  try {
    const entries = await loadLiveSteadfastParcels();
    const targetConsignment = (
      result.consignmentId ?? (mode === "cid" ? query : "")
    ).trim();
    const targetTracking = (
      result.trackingCode ?? (mode === "tracking" ? query : "")
    ).trim();
    const targetInvoice = normalizeInvoiceKey(
      result.invoice ?? (mode === "invoice" ? query : ""),
    );
    const match = entries
      .map(({ item, state }) => mapParcel(item, state))
      .find((row) => {
        if (
          targetConsignment &&
          row.consignmentId.trim() === targetConsignment
        ) {
          return true;
        }
        if (
          targetTracking &&
          row.trackingCode.trim().toLowerCase() ===
            targetTracking.toLowerCase()
        ) {
          return true;
        }
        return Boolean(
          targetInvoice &&
            row.invoice &&
            normalizeInvoiceKey(row.invoice) === targetInvoice,
        );
      });
    if (!match) return result;
    let steps = result.steps;
    if (steps.length === 0 && match.invoice) {
      try {
        const detailed = await getSteadfastTrackingStatus(
          "invoice",
          match.invoice,
        );
        if (detailed.steps.length > 0) steps = detailed.steps;
      } catch {
        // Keep the live status even when timeline fetch fails.
      }
    }
    return {
      ...result,
      consignmentId: result.consignmentId ?? (match.consignmentId || undefined),
      trackingCode: result.trackingCode ?? (match.trackingCode || undefined),
      invoice: result.invoice ?? (match.invoice || undefined),
      steps,
    };
  } catch {
    return result;
  }
}

export async function trackParcel(
  mode: "cid" | "invoice" | "tracking",
  q: string,
  options: { isAdmin?: boolean } = {},
) {
  const query = q.trim();
  const storeId = await getCurrentStoreId();
  const invoiceCandidates = [query];
  const local = query
    ? await prisma.courierBooking.findFirst({
        where: {
          ...(!options.isAdmin && storeId ? { storeId } : {}),
          ...(mode === "cid"
            ? { consignmentId: query }
            : mode === "invoice"
              ? { invoice: { in: invoiceCandidates } }
              : { trackingCode: query }),
        },
        select: {
          id: true,
          invoice: true,
          consignmentId: true,
          trackingCode: true,
          lastStatus: true,
        },
      })
    : null;

  if (local) {
    try {
      const live = local.consignmentId
        ? await getSteadfastTrackingStatus(
            "cid",
            local.consignmentId,
            local.invoice,
          )
        : await getSteadfastTrackingStatus(mode, query, local.invoice);
      const fullStatus = (live.returnStatus || live.deliveryStatus)
        .trim()
        .toLowerCase();
      await prisma.courierBooking
        .update({
          where: { id: local.id },
          data: {
            lastStatus: fullStatus,
            lastSyncedAt: new Date(),
            ...(live.trackingCode ? { trackingCode: live.trackingCode } : {}),
          },
        })
        .catch(() => undefined);

      return enrichTrackingIdentity(
        {
          ...live,
          query,
          mode,
          consignmentId: live.consignmentId ?? local.consignmentId ?? undefined,
          trackingCode: live.trackingCode ?? local.trackingCode ?? undefined,
          invoice: live.invoice ?? local.invoice ?? undefined,
        },
        mode,
        query,
      );
    } catch {
      if (local.lastStatus) {
        const split = splitTrackingStatus(local.lastStatus);
        return {
          query,
          mode,
          deliveryStatus: split.deliveryStatus,
          returnStatus: split.returnStatus,
          consignmentId: local.consignmentId ?? undefined,
          trackingCode: local.trackingCode ?? undefined,
          invoice: local.invoice ?? undefined,
          steps: [],
        };
      }
      throw createAppError(
        `Could not fetch live tracking status for "${query}".`,
        502,
      );
    }
  }

  // Non-admins must never fall back to the shared SteadFast account for parcels
  // that do not belong to their selected store.
  if (!options.isAdmin) {
    throw createAppError(
      `Parcel "${query}" was not found in this store.`,
      404,
    );
  }

  return enrichTrackingIdentity(
    await getSteadfastTrackingStatus(mode, query),
    mode,
    query,
  );
}

async function enrichReturnOrderIds(
  items: SteadfastReturnRequestItem[],
): Promise<SteadfastReturnRequestItem[]> {
  if (items.length === 0) return items;

  const invoices = Array.from(
    new Set(items.map((item) => item.invoice).filter(Boolean)),
  ) as string[];
  const consignments = Array.from(
    new Set(items.map((item) => item.consignmentId).filter(Boolean)),
  );
  const trackings = Array.from(
    new Set(items.map((item) => item.trackingCode).filter(Boolean)),
  ) as string[];

  if (
    invoices.length === 0 &&
    consignments.length === 0 &&
    trackings.length === 0
  ) {
    return items;
  }

  try {
    const storeId = await getCurrentStoreId();
    const claims = await prisma.courierBooking.findMany({
      where: {
        ...(storeId ? { storeId } : {}),
        OR: [
          ...(consignments.length
            ? [{ consignmentId: { in: consignments } }]
            : []),
          ...(trackings.length
            ? [{ trackingCode: { in: trackings } }]
            : []),
          ...(invoices.length ? [{ invoice: { in: invoices } }] : []),
        ],
      },
      select: {
        invoice: true,
        consignmentId: true,
        trackingCode: true,
        orderId: true,
        note: true,
      },
    });

    const byInvoice = new Map(
      claims.map((claim) => [claim.invoice, claim.orderId]),
    );
    const byConsignment = new Map(
      claims
        .filter((claim) => claim.consignmentId)
        .map((claim) => [claim.consignmentId as string, claim.orderId]),
    );
    const byTracking = new Map(
      claims
        .filter((claim) => claim.trackingCode)
        .map((claim) => [claim.trackingCode as string, claim.orderId]),
    );

    return items.map((item) => {
      const claim =
        byConsignment.get(item.consignmentId) ??
        byTracking.get(item.trackingCode ?? "") ??
        byInvoice.get(item.invoice ?? "");
      return { ...item, orderId: claim ?? null };
    });
  } catch {
    return items;
  }
}

export async function listReturnRequests(page = 1) {
  const rawItems = await enrichReturnOrderIds(
    await getSteadfastReturnRequests(page),
  );
  const items = rawItems.filter(
    (item) => !isResolvedReturnStatus(item.status ?? ""),
  );
  const storeId = await getCurrentStoreId();
  if (!storeId || items.length === 0) return items;

  const invoices = Array.from(
    new Set(items.map((item) => item.invoice).filter(Boolean)),
  ) as string[];
  const consignments = Array.from(
    new Set(items.map((item) => item.consignmentId).filter(Boolean)),
  );
  const trackings = Array.from(
    new Set(items.map((item) => item.trackingCode).filter(Boolean)),
  ) as string[];

  const claims = await prisma.courierBooking
    .findMany({
      where: {
        storeId,
        OR: [
          ...(invoices.length ? [{ invoice: { in: invoices } }] : []),
          ...(consignments.length
            ? [{ consignmentId: { in: consignments } }]
            : []),
          ...(trackings.length
            ? [{ trackingCode: { in: trackings } }]
            : []),
        ],
      },
      select: { invoice: true, consignmentId: true, trackingCode: true },
    })
    .catch(() => []);

  const allowed = new Set<string>();
  for (const claim of claims) {
    if (claim.invoice) allowed.add(claim.invoice);
    if (claim.consignmentId) allowed.add(claim.consignmentId);
    if (claim.trackingCode) allowed.add(claim.trackingCode);
  }

  return items.filter((item) =>
    [item.invoice, item.consignmentId, item.trackingCode].some(
      (key) => key && allowed.has(key),
    ),
  );
}

export async function getReturnRequestDetail(id: number | string) {
  const detail = await getSteadfastReturnRequestDetail(id);
  const [enriched] = await enrichReturnOrderIds([detail]);
  return { ...detail, orderId: enriched.orderId ?? null };
}

export interface BookingActor {
  id?: string;
  role?: string;
  name?: string;
}

function normalizeBookingActor(
  actor?: string | BookingActor,
): BookingActor | undefined {
  if (!actor) return undefined;
  if (typeof actor === "string") return { name: actor };
  return actor;
}

async function loadInvoiceCheckContext(
  currentStoreId: number,
  actor?: BookingActor,
): Promise<{
  isAdmin: boolean;
  accessibleStoreIds: Set<number>;
  storeNameById: Map<number, string>;
}> {
  const isAdmin = actor?.role === "admin";
  const stores = await prisma.store
    .findMany({ select: { id: true, name: true } })
    .catch(() => []);
  const storeNameById = new Map(stores.map((s) => [s.id, s.name]));

  const accessibleStoreIds = new Set<number>();
  if (currentStoreId > 0) accessibleStoreIds.add(currentStoreId);

  if (isAdmin) {
    for (const s of stores) accessibleStoreIds.add(s.id);
  } else if (actor?.id) {
    const accessible = await listAccessibleWooStores(
      actor.id,
      actor.role ?? "staff",
    ).catch(() => []);
    for (const s of accessible) accessibleStoreIds.add(s.id);
  }

  return { isAdmin, accessibleStoreIds, storeNameById };
}

async function reserveCourierBookingInvoice(params: {
  bookingStoreId: number;
  invoice: string;
  orderId: number | null;
  recipientName: string | null;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: number;
  note: string | null;
  actor?: BookingActor;
}): Promise<
  | { ok: true; booking: { id: number; bookingUid: string | null } }
  | { ok: false; conflict: InvoiceConflictResult }
> {
  const invoice = params.invoice.trim();
  const lockKey = `courier-invoice:${normalizeInvoiceKey(invoice)}`;
  const ctx = await loadInvoiceCheckContext(
    params.bookingStoreId,
    params.actor,
  );

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const existing = await tx.courierBooking.findFirst({
        where: {
          invoice: { equals: invoice, mode: "insensitive" },
          NOT: { status: "failed", consignmentId: null },
        },
        orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
        select: {
          id: true,
          storeId: true,
          invoice: true,
          orderId: true,
          consignmentId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      if (existing) {
        return {
          ok: false as const,
          conflict: formatInvoiceConflict({
            invoice,
            existing,
            currentStoreId: params.bookingStoreId,
            storeNameById: ctx.storeNameById,
            accessibleStoreIds: ctx.accessibleStoreIds,
            isAdmin: ctx.isAdmin,
          }),
        };
      }

      const booking = await tx.courierBooking.create({
        data: {
          storeId: params.bookingStoreId,
          invoice,
          orderId: params.orderId,
          recipientName: params.recipientName,
          recipientPhone: params.recipientPhone,
          recipientAddress: params.recipientAddress,
          codAmount: params.codAmount,
          note: params.note,
          status: "pending",
        },
        select: { id: true, bookingUid: true },
      });

      return { ok: true as const, booking };
    },
    { timeout: 15_000 },
  );
}

async function checkInvoiceAvailable(
  bookingStoreId: number,
  invoice: string,
  actor?: BookingActor,
): Promise<InvoiceConflictResult | null> {
  const trimmed = invoice.trim();
  if (!trimmed) return null;
  const ctx = await loadInvoiceCheckContext(bookingStoreId, actor);
  const existing = await prisma.courierBooking.findFirst({
    where: {
      invoice: { equals: trimmed, mode: "insensitive" },
      NOT: { status: "failed", consignmentId: null },
    },
    orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    select: {
      id: true,
      storeId: true,
      invoice: true,
      orderId: true,
      consignmentId: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!existing) return null;
  return formatInvoiceConflict({
    invoice: trimmed,
    existing,
    currentStoreId: bookingStoreId,
    storeNameById: ctx.storeNameById,
    accessibleStoreIds: ctx.accessibleStoreIds,
    isAdmin: ctx.isAdmin,
  });
}

export async function createSteadfastOrder(
  rawInput: SteadfastCreateOrderInput,
  options: { allowActive?: boolean; actor?: BookingActor } = {},
): Promise<SteadfastCreateOrderResult> {
  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  const input = {
    ...rawInput,
    invoice: rawInput.invoice.trim(),
  };
  if (!input.invoice.trim()) {
    throw createAppError("Invoice is required.", 422, {
      code: "INVOICE_REQUIRED",
      field: "invoice",
    });
  }

  let itemDescription = (input.itemDescription ?? "").trim();

  const phone = normalizeBdPhone(input.recipientPhone);
  const address = input.recipientAddress.trim();
  if (!isValidBdPhone(phone)) {
    throw createAppError("Recipient phone must be an 11-digit BD number.", 422);
  }
  if (address.length < 10) {
    throw createAppError("Recipient address is required.", 422);
  }

  if (input.orderId) {
    let order: Awaited<ReturnType<typeof getOrderById>>;
    try {
      order = await getOrderById(input.orderId);
    } catch {
      throw createAppError(
        "Could not verify the WooCommerce order COD limit. Booking blocked; please try again.",
        422,
      );
    }

    if (!itemDescription) {
      itemDescription = orderItemDescription(order);
    }
    const cap = orderCodCapPaisa(order);
    if (toPaisa(input.codAmount) > cap) {
      throw createAppError(
        `COD amount exceeds the allowed limit of ${fromPaisa(cap)}. Paid and refunded amounts are excluded from COD.`,
        422,
      );
    }
  }

  if (input.orderId && !options.allowActive) {
    const active = await prisma.courierBooking.findFirst({
      where: {
        orderId: input.orderId,
        storeId: bookingStoreId,
        status: { notIn: ["superseded", "failed"] },
      },
      select: { consignmentId: true },
    });
    if (active) {
      throw createAppError(
        `Order #${input.orderId} already has an active SteadFast parcel${active.consignmentId ? ` (CID ${active.consignmentId})` : ""}. Resolve or return it before booking again.`,
        409,
      );
    }
  }

  // Atomically check invoice uniqueness across ALL stores and reserve pending row.
  const reservation = await reserveCourierBookingInvoice({
    bookingStoreId,
    invoice: input.invoice,
    orderId: input.orderId ?? null,
    recipientName: input.recipientName.trim() || null,
    recipientPhone: phone,
    recipientAddress: address,
    codAmount: Math.max(0, Number(input.codAmount) || 0),
    note: input.note?.trim() || null,
    actor: options.actor,
  });
  if (!reservation.ok) {
    throw createAppError(reservation.conflict.message, 409, {
      code: reservation.conflict.code,
      field: reservation.conflict.field,
      invoice: reservation.conflict.invoice,
    });
  }
  const createdBooking = reservation.booking;

  let data: Record<string, unknown>;
  try {
    data = await steadfastWrite<Record<string, unknown>>("/create_order", {
      invoice: input.invoice,
      recipient_name: input.recipientName,
      recipient_phone: phone,
      recipient_address: address,
      cod_amount: input.codAmount,
      note: input.note ?? "",
      ...(itemDescription
        ? { item_description: itemDescription.slice(0, 200) }
        : {}),
    });
  } catch (error) {
    const rawMessage =
      error instanceof Error ? error.message : "Booking failed";
    const isSfDup = isSteadfastDuplicateInvoiceError(rawMessage);
    const message = isSfDup
      ? formatSteadfastPanelDuplicateMessage(input.invoice)
      : rawMessage;
    await prisma.courierBooking.update({
      where: { id: createdBooking.id },
      data: { status: "failed", error: message },
    });
    await prisma.activityLog.create({
      data: {
        storeId: bookingStoreId,
        actor: options.actor?.name || "System",
        action: "SteadFast booking failed",
        entity: "courier",
        entityId: String(input.orderId ?? input.invoice),
        meta: {
          detail: message,
          invoice: input.invoice,
          bookingUid: createdBooking.bookingUid,
        },
      },
    });
    await notifyEvent({
      storeId: await getCurrentStoreId(),
      type: "booking_failed",
      title: `Booking failed — ${input.invoice}`,
      message,
      link: input.orderId ? `/orders/${input.orderId}` : "/courier",
      eventKey: `bookfail:${input.invoice}:${Date.now()}`,
    });
    if (isSfDup) {
      throw createAppError(message, 409, {
        code: "STEADFAST_DUPLICATE_INVOICE",
        field: "invoice",
        invoice: input.invoice,
      });
    }
    throw error;
  }

  const consignment = (data.consignment ?? data.data ?? data) as Record<
    string,
    unknown
  >;
  const consignmentId = String(
    consignment.consignment_id ?? consignment.consignmentId ?? "",
  );
  const trackingCode = String(
    consignment.tracking_code ?? consignment.trackingCode ?? "",
  );
  const status = String(consignment.status ?? "in_review");

  if (!consignmentId) {
    const msg =
      typeof data.message === "string" ? data.message : "No consignment returned";
    await prisma.courierBooking.update({
      where: { id: createdBooking.id },
      data: { status: "failed", error: msg },
    });
    throw createAppError(`SteadFast booking failed: ${msg}`, 502);
  }

  await prisma.courierBooking.update({
    where: { id: createdBooking.id },
    data: {
      status: "booked",
      consignmentId,
      trackingCode: trackingCode || null,
      error: null,
    },
  });

  if (input.orderId && input.note !== undefined) {
    await wooWrite(`/orders/${input.orderId}`, "PUT", {
      customer_note: input.note.trim(),
    }).catch(() => {});
  }

  return { consignmentId, trackingCode, status };
}

const TERMINAL_PARCEL_STATUSES = new Set([
  "delivered",
  "partial_delivered",
  "cancelled",
]);

function isTerminalParcelStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  if (!normalized) return false;
  return (
    TERMINAL_PARCEL_STATUSES.has(normalized) ||
    normalized.endsWith("_return_received")
  );
}

export async function resendSteadfastOrder(
  input: SteadfastCreateOrderInput,
  actor?: string | BookingActor,
): Promise<SteadfastCreateOrderResult> {
  if (!input.orderId) {
    throw createAppError("Order ID is required to resend a parcel.", 422);
  }
  const normalizedActor = normalizeBookingActor(actor);
  return withOrderBookingLock(input.orderId, () =>
    resendSteadfastOrderLocked(input, normalizedActor),
  );
}

async function resendSteadfastOrderLocked(
  input: SteadfastCreateOrderInput,
  actor?: BookingActor,
): Promise<SteadfastCreateOrderResult> {
  if (!input.orderId) {
    throw createAppError("Order ID is required to resend a parcel.", 422);
  }

  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  const trimmedInvoice = input.invoice.trim();
  if (!trimmedInvoice) {
    throw createAppError("Invoice is required.", 422, {
      code: "INVOICE_REQUIRED",
      field: "invoice",
    });
  }

  // Pre-check global invoice uniqueness BEFORE superseding any existing booking.
  const preConflict = await checkInvoiceAvailable(
    bookingStoreId,
    trimmedInvoice,
    actor,
  );
  if (preConflict) {
    throw createAppError(preConflict.message, 409, {
      code: preConflict.code,
      field: preConflict.field,
      invoice: preConflict.invoice,
    });
  }

  const conditions: Array<Record<string, unknown>> = [
    { orderId: input.orderId, storeId: bookingStoreId },
  ];
  if (input.originalInvoice?.trim()) {
    const original = input.originalInvoice.trim();
    conditions.push({
      storeId: bookingStoreId,
      invoice: original,
    });
  }

  let existing = await prisma.courierBooking.findFirst({
    where: { OR: conditions, consignmentId: { not: null } },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      consignmentId: true,
      lastStatus: true,
    },
  });

  if (!existing) {
    try {
      const wooOrder = await getOrderById(input.orderId);
      const metaCid =
        metaValue(wooOrder, CONSIGNMENT_META) ||
        metaValue(wooOrder, "steadfast_consignment_id");
      if (metaCid) {
        existing = { id: 0, consignmentId: metaCid, lastStatus: null };
      }
    } catch {
      // Woo metadata lookup is best-effort.
    }
  }

  if (existing) {
    let liveStatus = "";
    const existingCid = existing.consignmentId ?? "";

    if (!existingCid) {
      throw createAppError(
        "The existing booking has no consignment ID to verify. Resend is blocked; please check the SteadFast dashboard.",
        409,
      );
    }

    try {
      const live = await getSteadfastTrackingStatus("cid", existingCid);
      liveStatus = live.deliveryStatus;
    } catch {
      await prisma.activityLog.create({
        data: {
          storeId: bookingStoreId,
        actor: "System",
          action: "Parcel resend blocked",
          entity: "courier",
          entityId: String(input.orderId),
          meta: {
            orderId: input.orderId,
            invoice: input.invoice,
            oldConsignmentId: existing.consignmentId,
            reason: "Live SteadFast status could not be verified.",
          },
        },
      });

      throw createAppError(
        "Could not verify the live SteadFast status for the existing parcel. Resend is blocked; please try again or check the SteadFast dashboard.",
        409,
      );
    }

    if (existing.id > 0) {
      await prisma.courierBooking.updateMany({
        where: { id: existing.id },
        data: { lastStatus: liveStatus },
      });
    }

    if (!isTerminalParcelStatus(liveStatus)) {
      if (!input.force) {
        // The admin knowingly resends, so this is a confirmation gate, not a
        // hard block. The flag lets the UI ask before overriding.
        throw createAppError(
          `Order #${input.orderId} already has an active SteadFast parcel (CID ${existing.consignmentId}, status ${liveStatus || "unknown"}). Resend needs confirmation until the parcel is delivered, cancelled or returned.`,
          409,
          {
            code: "ACTIVE_PARCEL",
            orderId: input.orderId,
            oldConsignmentId: existing.consignmentId,
            oldStatus: liveStatus || "unknown",
          },
        );
      }

      // Confirmed override: clear every prior active booking for this order so
      // a stale row cannot defeat the confirmation via the shared guard.
      await prisma.courierBooking.updateMany({
        where: {
          orderId: input.orderId,
          storeId: bookingStoreId,
          status: { notIn: ["superseded", "failed"] },
        },
        data: { status: "superseded" },
      });
    } else if (existing.id > 0) {
      await prisma.courierBooking.updateMany({
        where: { id: existing.id },
        data: { status: "superseded" },
      });
    }
  }

  const booking = await createSteadfastOrder(
    { ...input, invoice: trimmedInvoice },
    {
      allowActive: Boolean(input.force),
      actor,
    },
  );

  // Task 6: Rebooking a returned order with a new invoice resets returnedQty = 0
  // and runs syncOrderStock to deduct the order quantities again.
  if (input.orderId) {
    await prisma.orderStockLine.updateMany({
      where: { storeId: bookingStoreId, orderId: input.orderId },
      data: { returnedQty: 0 },
    });
    const orderForStock = await getOrderById(input.orderId).catch(() => null);
    if (orderForStock) {
      await syncOrderStock(orderForStock, {
        storeId: bookingStoreId,
        actorName: actor?.name || "System",
        statusOverride: "processing",
        isDispatchedOverride: false,
        note: `Resend booking ${trimmedInvoice} for order #${orderForStock.number ?? input.orderId}`,
      }).catch(() => undefined);
    }
  }

  if (input.orderId && booking.consignmentId) {
    try {
      await wooWrite(`/orders/${input.orderId}`, "PUT", {
        meta_data: [
          { key: CONSIGNMENT_META, value: booking.consignmentId },
          { key: TRACKING_META, value: booking.trackingCode },
          { key: STATUS_META, value: booking.status },
        ],
      });
    } catch {
      // The parcel is booked; metadata sync can be retried by reconcile.
    }
  }

  await recordOrderTimeline({
    orderId: input.orderId,
    type: "resend",
    actor: actor?.name,
    message: `Parcel resent (${booking.consignmentId}).`,
  });

  return booking;
}

export interface BookOrderResult {
  id: number;
  ok: boolean;
  skipped?: boolean;
  consignmentId?: string;
  reason?: string;
}

// Book selected orders by Woo id: only processing orders are booked, the rest
// are skipped with a reason. Each success writes its own timeline event.
export async function bookOrdersByIds(
  orderIds: number[],
  actor?: string | BookingActor,
): Promise<BookOrderResult[]> {
  const results: BookOrderResult[] = [];
  const unique = Array.from(
    new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0)),
  );

  for (const id of unique) {
    try {
      const order = await getOrderById(id);
      if (!order) {
        results.push({ id, ok: false, skipped: true, reason: "Order not found." });
        continue;
      }
      if (order.status !== "processing") {
        results.push({
          id,
          ok: false,
          skipped: true,
          reason: `Skipped: status is ${order.status}.`,
        });
        continue;
      }
      const booking = await bookSteadfastForOrder(order, actor, {
        manual: true,
      });
      if (booking.booked) {
        results.push({ id, ok: true, consignmentId: booking.consignmentId });
      } else {
        results.push({
          id,
          ok: false,
          reason: booking.reason ?? "Booking failed.",
        });
      }
    } catch (error) {
      results.push({
        id,
        ok: false,
        reason: error instanceof Error ? error.message : "Booking failed.",
      });
    }
  }

  return results;
}

export async function createSteadfastBulkOrders(
  items: SteadfastCreateOrderInput[],
  actor?: BookingActor,
) {
  if (items.length > 500) {
    throw createAppError("Provide at most 500 parcels.", 422);
  }

  type BulkPayload = {
    invoice: string;
    recipient_name: string;
    recipient_phone: string;
    recipient_address: string;
    cod_amount: number;
    note?: string;
    item_description?: string;
  };

  const results: Array<{
    invoice: string;
    status: string;
    consignmentId?: string;
    trackingCode?: string;
    error?: string;
  }> = [];

  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  items = items.map((item) => ({
    ...item,
    invoice: item.invoice.trim(),
  }));

  const pending: Array<{
    item: SteadfastCreateOrderInput;
    payload: BulkPayload;
  }> = [];

  const orderIds = items
    .map((item) => item.orderId)
    .filter((id): id is number => Boolean(id));
  if (new Set(orderIds).size !== orderIds.length) {
    throw createAppError(
      "Duplicate orders in the same bulk request are not allowed.",
      422,
    );
  }

  const activeOrderRows = orderIds.length
    ? await prisma.courierBooking.findMany({
        where: {
          orderId: { in: orderIds },
          storeId: bookingStoreId,
          status: { notIn: ["superseded", "failed"] },
        },
        select: { orderId: true, consignmentId: true },
      })
    : [];
  const activeOrderMap = new Map(
    activeOrderRows.map((row) => [row.orderId ?? 0, row.consignmentId ?? ""]),
  );

  // Same COD cap as single/resend booking, checked server-side per order.
  const codCapByOrderId = new Map<number, number | null>();
  const itemDescriptionByOrderId = new Map<number, string>();
  await Promise.all(
    orderIds.map(async (orderId) => {
      try {
        const order = await getOrderById(orderId);
        codCapByOrderId.set(orderId, orderCodCapPaisa(order));
        const description = orderItemDescription(order);
        if (description) itemDescriptionByOrderId.set(orderId, description);
      } catch {
        codCapByOrderId.set(orderId, null);
      }
    }),
  );

  const seenInvoices = new Set<string>();

  for (const item of items) {
    const invoice = item.invoice.trim();
    if (!invoice) {
      results.push({
        invoice: "",
        status: "error",
        error: "Invoice is required.",
      });
      continue;
    }



    const invoiceKey = normalizeInvoiceKey(invoice);
    if (seenInvoices.has(invoiceKey)) {
      results.push({
        invoice,
        status: "error",
        error: `Duplicate invoice ${invoice} in the same bulk request.`,
      });
      continue;
    }
    seenInvoices.add(invoiceKey);

    if (item.orderId) {
      const cap = codCapByOrderId.get(item.orderId);
      if (cap === null || cap === undefined) {
        results.push({
          invoice,
          status: "error",
          error: "Could not verify the WooCommerce order COD limit. Booking blocked; please try again.",
        });
        continue;
      }
      if (toPaisa(item.codAmount) > cap) {
        results.push({
          invoice,
          status: "error",
          error: `COD amount exceeds the allowed limit of ${fromPaisa(cap)}. Paid and refunded amounts are excluded from COD.`,
        });
        continue;
      }
    }

    if (item.orderId && activeOrderMap.has(item.orderId)) {
      results.push({
        invoice,
        status: "error",
        error: `Order #${item.orderId} already has an active SteadFast parcel (CID ${activeOrderMap.get(item.orderId)}).`,
      });
      continue;
    }

    const name = item.recipientName.trim();
    const phone = normalizeBdPhone(item.recipientPhone);
    const address = item.recipientAddress.trim();

    if (!name) {
      results.push({
        invoice,
        status: "error",
        error: "Recipient name is required.",
      });
      continue;
    }
    if (!isValidBdPhone(phone)) {
      results.push({
        invoice,
        status: "error",
        error: "Recipient phone is invalid.",
      });
      continue;
    }
    if (!address) {
      results.push({
        invoice,
        status: "error",
        error: "Recipient address is required.",
      });
      continue;
    }

    const itemDescription = (
      item.itemDescription?.trim() ||
      (item.orderId ? itemDescriptionByOrderId.get(item.orderId) : "") ||
      ""
    ).slice(0, 200);

    pending.push({
      item: { ...item, recipientPhone: phone },
      payload: {
        invoice: invoice.slice(0, 100),
        recipient_name: name.slice(0, 100),
        recipient_phone: phone.slice(0, 40),
        recipient_address: address.slice(0, 490),
        cod_amount: Math.max(0, Number(item.codAmount) || 0),
        ...(item.note?.trim()
          ? { note: item.note.trim().slice(0, 480) }
          : {}),
        ...(itemDescription ? { item_description: itemDescription } : {}),
      },
    });
  }

  if (pending.length === 0) {
    return {
      total: items.length,
      succeeded: 0,
      failed: items.length,
      results,
    };
  }

  const reserved: Array<{
    item: SteadfastCreateOrderInput;
    payload: BulkPayload;
    bookingId: number;
  }> = [];

  // Atomically reserve each invoice across ALL stores; conflicting rows report
  // their exact reason while valid rows continue to book.
  for (const entry of pending) {
    const reservation = await reserveCourierBookingInvoice({
      bookingStoreId,
      invoice: entry.payload.invoice,
      orderId: entry.item.orderId ?? null,
      recipientName: entry.payload.recipient_name,
      recipientPhone: entry.payload.recipient_phone,
      recipientAddress: entry.payload.recipient_address,
      codAmount: entry.payload.cod_amount,
      note: entry.item.note?.trim() || null,
      actor,
    });
    if (!reservation.ok) {
      results.push({
        invoice: entry.payload.invoice,
        status: "error",
        error: reservation.conflict.message,
      });
      continue;
    }
    reserved.push({
      ...entry,
      bookingId: reservation.booking.id,
    });
  }

  const bookingIdByInvoice = new Map(
    reserved.map((row) => [normalizeInvoiceKey(row.payload.invoice), row.bookingId]),
  );
  const toSend = reserved;
  let response: { data?: unknown };

  if (toSend.length === 0) {
    return {
      total: items.length,
      succeeded: 0,
      failed: items.length,
      results,
    };
  }

  try {
    response = await steadfastWrite<{ data?: unknown }>(
      "/create_order/bulk-order/extended",
      { data: toSend.map(({ payload }) => payload) },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Bulk booking failed.";
    const createdIds = reserved.map((row) => row.bookingId);
    if (createdIds.length > 0) {
      await prisma.courierBooking.updateMany({
        where: { id: { in: createdIds } },
        data: { status: "failed", error: message },
      });
    }
    throw error;
  }

  const rows = Array.isArray(response.data) ? response.data : [];
  const byInvoice = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const invoice = String(record.invoice ?? "").trim();
    if (invoice) byInvoice.set(normalizeInvoiceKey(invoice), record);
  }

  for (const { item, payload } of toSend) {
    const invoice = payload.invoice;
    const invoiceKey = normalizeInvoiceKey(invoice);
    const bookingId = bookingIdByInvoice.get(invoiceKey);
    const row = byInvoice.get(invoiceKey);

    if (!row) {
      const error = "SteadFast did not return a result for this invoice.";
      results.push({ invoice, status: "error", error });
      if (bookingId) {
        await prisma.courierBooking.update({
          where: { id: bookingId },
          data: { status: "failed", error },
        });
      }
      continue;
    }

    const status = String(row.status ?? "").toLowerCase();
    const errorValue = row.error;
    const error = Array.isArray(errorValue)
      ? errorValue.join(" ")
      : String(errorValue ?? "").trim();
    const consignmentId = row.consignment_id
      ? String(row.consignment_id)
      : "";
    const trackingCode = row.tracking_code ? String(row.tracking_code) : "";

    if (status === "success" && consignmentId) {
      results.push({
        invoice,
        status: "success",
        consignmentId,
        trackingCode,
      });
      if (bookingId) {
        await prisma.courierBooking.update({
          where: { id: bookingId },
          data: {
            status: "booked",
            consignmentId,
            trackingCode: trackingCode || null,
            error: null,
            lastStatus: "in_review",
          },
        });
      }
      if (item.orderId && item.note !== undefined) {
        await wooWrite(`/orders/${item.orderId}`, "PUT", {
          customer_note: item.note.trim(),
        }).catch(() => {});
      }
    } else {
      const rawMessage = error || "SteadFast rejected this parcel.";
      const message = isSteadfastDuplicateInvoiceError(rawMessage)
        ? formatSteadfastPanelDuplicateMessage(invoice)
        : rawMessage;
      results.push({ invoice, status: "error", error: message });
      if (bookingId) {
        await prisma.courierBooking.update({
          where: { id: bookingId },
          data: { status: "failed", error: message },
        });
      }
    }
  }

  return {
    total: items.length,
    succeeded: results.filter((item) => item.status === "success").length,
    failed: results.filter((item) => item.status !== "success").length,
    results,
  };
}

function isDuplicateReturnMessage(message: string): boolean {
  return /(already|duplicate|exists)/i.test(message);
}

function normalizeReturnRequestError(error: unknown): Error {
  const message = error instanceof Error ? error.message.trim() : "";

  if (isDuplicateReturnMessage(message)) {
    return createAppError(
      "A return request already exists for this parcel. Track it from the return queue below.",
      409,
    );
  }

  if (/unavailable|timed? ?out|failed to fetch|network|ECONN/i.test(message)) {
    return createAppError(
      "Could not reach SteadFast to create the return request. Check the connection and try again.",
      502,
    );
  }

  if (!message || /HTTP \d+|rejected the request|credentials/i.test(message)) {
    return createAppError(
      "Return request could not be created. The parcel may already have an active return request, or it may not be eligible for return.",
      422,
    );
  }

  return error instanceof Error
    ? error
    : createAppError("Return request could not be created.", 422);
}

export async function createSteadfastReturnRequest(
  input: SteadfastReturnRequestInput,
): Promise<SteadfastReturnRequestItem> {
  const payload: Record<string, string | number> = {};

  if (input.consignmentId?.trim()) {
    const value = input.consignmentId.trim();
    payload.consignment_id = /^\d+$/.test(value) ? Number(value) : value;
  } else if (input.invoice?.trim()) {
    payload.invoice = input.invoice.trim();
  } else if (input.trackingCode?.trim()) {
    payload.tracking_code = input.trackingCode.trim();
  }
  if (input.reason?.trim()) payload.reason = input.reason.trim();

  let data: Record<string, unknown>;
  try {
    data = await steadfastWrite<Record<string, unknown>>(
      "/create_return_request",
      payload,
    );
  } catch (error) {
    throw normalizeReturnRequestError(error);
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw createAppError(
      "Return request could not be created. SteadFast returned an unexpected response. Please try again.",
      502,
    );
  }

  const record =
    data.data && typeof data.data === "object" && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : data;

  const message = String(data.message ?? record.message ?? "").trim();
  if (isDuplicateReturnMessage(message)) {
    throw createAppError(
      "A return request already exists for this parcel. Track it from the return queue below.",
      409,
    );
  }

  const id = Number(record.id ?? data.id) || 0;
  const consignmentId = String(
    record.consignment_id ??
      record.consignmentId ??
      data.consignment_id ??
      data.consignmentId ??
      payload.consignment_id ??
      "",
  );

  const failed =
    data.success === false ||
    data.ok === false ||
    record.success === false ||
    record.ok === false ||
    (typeof data.status === "number" && data.status >= 400) ||
    (typeof record.status === "number" && record.status >= 400) ||
    /^(error|failed|fail|rejected)$/i.test(
      String(data.status ?? record.status ?? ""),
    );

  if (failed) {
    throw createAppError(
      message ||
        "Return request could not be created. The parcel may not be eligible for return.",
      422,
    );
  }

  if (!id && !consignmentId) {
    throw createAppError(
      message ||
        "Return request could not be created. The parcel may already have an active return request, or it may not be eligible for return.",
      422,
    );
  }

  const storeId = await getCurrentStoreId();
  const invoice = input.invoice?.trim();
  const trackingCode = input.trackingCode?.trim();
  let returnOrderId: number | null = null;
  if (invoice || consignmentId || trackingCode) {
    const claim = await prisma.courierBooking
      .findFirst({
        where: {
          ...(storeId ? { storeId } : {}),
          OR: [
            ...(consignmentId ? [{ consignmentId }] : []),
            ...(trackingCode ? [{ trackingCode }] : []),
            ...(invoice ? [{ invoice }] : []),
          ],
        },
        select: { id: true, orderId: true },
      })
      .catch(() => null);
    if (claim) {
      returnOrderId = claim.orderId ?? null;
      await prisma.courierBooking
        .update({
          where: { id: claim.id },
          data: {
            returnReason: input.reason?.trim() || "Return requested",
            requestedAt: new Date(
              String(record.created_at ?? data.created_at ?? Date.now()),
            ),
          },
        })
        .catch(() => undefined);
    }
  }
  if (returnOrderId) {
    await recordOrderTimeline({
      orderId: returnOrderId,
      type: "return",
      actor: "System",
      message: `Return request created${
        input.reason?.trim() ? `: ${input.reason.trim()}` : ""
      }.`,
    });
  }

  return {
    id,
    consignmentId,
    reason: String(record.reason ?? data.reason ?? payload.reason ?? "—"),
    status: String(record.status ?? data.status ?? "pending"),
    createdAt: String(
      record.created_at ?? data.created_at ?? new Date().toISOString(),
    ),
  };
}

export async function listPoliceStations() {
  return getSteadfastPoliceStations();
}

export async function createSteadfastPickupRequest(
  input: SteadfastPickupRequestInput,
): Promise<SteadfastPickupRequestResult> {
  const data = await steadfastWrite<Record<string, unknown>>(
    "/create_pickup_request",
    {
      police_station_id: input.policeStationId,
      address_id: input.addressId ?? (await resolveSteadfastPickupAddressId()),
      address: input.address.trim(),
      contact_number: input.contactNumber.trim(),
      ...(input.estimQty !== undefined ? { estim_qty: input.estimQty } : {}),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    },
  );

  const record =
    data.data && typeof data.data === "object" && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : {};
  const pickupId = Number(record.id);
  const statusValue = record.req_status ?? data.status;

  return {
    status:
      typeof statusValue === "string" && statusValue.trim()
        ? statusValue.trim()
        : "pending",
    message: String(data.message ?? "Pickup request submitted."),
    ...(Number.isFinite(pickupId) && pickupId > 0 ? { pickupId } : {}),
    ...(record.created_at ? { createdAt: String(record.created_at) } : {}),
    ...(record.estim_qty !== undefined
      ? { estimQty: Number(record.estim_qty) }
      : {}),
    ...(record.note ? { note: String(record.note) } : {}),
  };
}

export interface SteadfastBookingResult {
  booked: boolean;
  consignmentId?: string;
  reason?: string;
}

export async function bookSteadfastForOrder(
  orderOrId: WooOrder | number,
  actor?: string | BookingActor,
  options: { manual?: boolean } = {},
): Promise<SteadfastBookingResult> {
  const normalizedActor = normalizeBookingActor(actor);
  const availability = await resolveIntegrationAvailability();
  if (!availability.autoBook && !options.manual) {
    return { booked: false, reason: "Auto-book is disabled." };
  }

  if (!availability.steadfastConfigured) {
    return { booked: false, reason: "SteadFast is not configured." };
  }

  const order =
    typeof orderOrId === "number"
      ? await getOrderById(orderOrId)
      : orderOrId;

  if (metaValue(order, CONSIGNMENT_META)) {
    return { booked: false, reason: "Order is already booked." };
  }

  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  const typedInvoice = metaValue(order, "_erp_invoice").trim();
  const invoice =
    typedInvoice || buildAutoBookInvoice(bookingStoreId, order.number || order.id);
  const claim = await prisma.courierBooking.findFirst({
    where: {
      orderId: order.id,
      storeId: bookingStoreId,
    },
    orderBy: { updatedAt: "desc" },
    select: { id: true, status: true, consignmentId: true, updatedAt: true },
  });
  if (claim?.consignmentId) {
    return {
      booked: false,
      reason: "Order already has a SteadFast consignment.",
    };
  }
  if (claim?.status === "pending") {
    const stale = Date.now() - claim.updatedAt.getTime() > 2 * 60 * 1000;
    if (!stale) {
      return { booked: false, reason: "Booking already in progress." };
    }
  }
  const billing = order.billing ?? {};
  const shipping = order.shipping ?? {};
  const phone = normalizeBdPhone(billing.phone || shipping.phone);
  const address = customerAddress(order);
  const codAmount = fromPaisa(orderCodCapPaisa(order));

  if (claim?.status === "failed" || claim?.status === "pending") {
    const targetInvoice = invoice.trim();
    const expectedCodPaisa = toPaisa(codAmount);
    const candidates: Array<{
      consignmentId: string;
      trackingCode: string;
      phone: string;
      codPaisa: number;
    }> = [];

    for (const state of ["in_review", "delivery_processing"] as const) {
      for (let page = 1; page <= 5; page += 1) {
        try {
          const list = await getSteadfastParcelsByState(state, page);
          for (const item of list.data ?? []) {
            if (String(item.invoice ?? "").trim() !== targetInvoice) continue;
            const cid = String(item.consignment_id ?? "").trim();
            if (!cid) continue;
            candidates.push({
              consignmentId: cid,
              trackingCode: String(item.tracking_code ?? "").trim(),
              phone: normalizeBdPhone(item.recipient_phone),
              codPaisa: toPaisa(item.cod_amount),
            });
          }
          if (
            (list.data ?? []).length === 0 ||
            page >= (list.meta?.last_page ?? 1)
          ) {
            break;
          }
        } catch {
          break;
        }
      }
    }

    const exactMatches = candidates.filter(
      (item) => item.phone === phone && item.codPaisa === expectedCodPaisa,
    );

    if (exactMatches.length === 1) {
      const match = exactMatches[0];
      const otherStoreClaim = await prisma.courierBooking.findFirst({
        where: {
          consignmentId: match.consignmentId,
          OR: [
            { storeId: { not: bookingStoreId } },
            { storeId: null },
          ],
        },
        select: { id: true },
      });
      if (otherStoreClaim) {
        const reason =
          "A parcel with this invoice already belongs to another store on the shared SteadFast account. Use a different invoice or link manually.";
        await prisma.courierBooking.update({
          where: { id: claim.id },
          data: { status: "manual_link", error: reason },
        });
        return { booked: false, reason };
      }

      await prisma.courierBooking.update({
        where: { id: claim.id },
        data: {
          status: "booked",
          consignmentId: match.consignmentId,
          trackingCode: match.trackingCode || null,
          error: null,
        },
      });
      await recordOrderTimeline({
        orderId: order.id,
        type: "booking",
        actor: normalizedActor?.name,
        message: `Parcel recovered and linked (${match.consignmentId}).`,
      });
      return {
        booked: true,
        consignmentId: match.consignmentId,
      };
    }

    if (candidates.length > 0) {
      const reason =
        "SteadFast already has a parcel with this invoice, but phone/COD did not match uniquely. Marked for manual linking.";
      await prisma.courierBooking.update({
        where: { id: claim.id },
        data: { status: "manual_link", error: reason },
      });
      return { booked: false, reason };
    }

    await prisma.courierBooking.delete({
      where: { id: claim.id },
    });
  }

  if (!phone || !address) {
    return {
      booked: false,
      reason: "Order is missing a phone number or address.",
    };
  }

  const booking = await createSteadfastOrder(
    {
      invoice,
      orderId: order.id,
      recipientName: customerName(order),
      recipientPhone: phone,
      recipientAddress: address,
      codAmount,
      note: (order.customer_note ?? "").slice(0, 480),
      itemDescription: orderItemDescription(order),
    },
    { actor: normalizedActor },
  );

  try {
    await wooWrite(`/orders/${order.id}`, "PUT", {
      meta_data: [
        { key: CONSIGNMENT_META, value: booking.consignmentId },
        { key: TRACKING_META, value: booking.trackingCode },
        { key: STATUS_META, value: booking.status },
      ],
    });
  } catch (error) {
    throw createAppError(
      `Booked consignment ${booking.consignmentId}, but could not save it to the order: ${
        error instanceof Error ? error.message : String(error)
      }`,
      502,
    );
  }

  await recordOrderTimeline({
    orderId: order.id,
    type: "booking",
    actor: normalizedActor?.name,
    message: `Parcel booked (${booking.consignmentId}).`,
  });

  return { booked: true, consignmentId: booking.consignmentId };
}
