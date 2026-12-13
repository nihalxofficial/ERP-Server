import { getCurrencyDisplay, getSteadfastPickupAddressId } from "../../config/env";
import { createAppError } from "../../middlewares/errorHandler";
import { getCurrentStoreId, resolveIntegrationAvailability } from "../stores/stores.service";
import { getContextRole } from "../../utils/requestContext";
import { notifyEvent } from "../notifications/notifications.service";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastParcelsByState,
  getSteadfastParcelStates,
  getSteadfastPoliceStations,
  getSteadfastReturnRequestDetail,
  getSteadfastReturnRequests,
  getSteadfastTrackingStatus,
  splitTrackingStatus,
  steadfastWrite,
} from "../../utils/steadfast";
import { getOrderById, getOrdersPage, wooWrite } from "../../utils/woocommerce";
import { fromPaisa, orderCodCapPaisa, toPaisa } from "../../utils/money";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import type {
  CourierBookingRow,
  CourierBookingsPageData,
  CourierStateFilter,
  SteadfastCreateOrderInput,
  SteadfastCreateOrderResult,
  SteadfastParcelItem,
  SteadfastParcelStateKey,
  SteadfastParcelStates,
  SteadfastPickupRequestInput,
  SteadfastPickupRequestResult,
SteadfastReturnRequestInput,
  SteadfastReturnRequestItem,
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
export function storeInvoice(
  storeId: number | null | undefined,
  invoice: string,
): string {
  const raw = invoice.trim();
  if (!storeId || !raw) return raw;
  const prefix = `S${storeId}-`;
  return raw.startsWith(prefix) ? raw : `${prefix}${raw}`;
}

export function orderNumberFromInvoice(invoice: string): string {
  return invoice.trim().replace(/^S\d+-/, "");
}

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
  const billing = order.billing ?? order.shipping;
  const name = [billing?.first_name, billing?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || billing?.company || "Customer";
}

function customerAddress(order: WooOrder): string {
  const address = order.shipping ?? order.billing;
  return [
    address?.address_1,
    address?.address_2,
    address?.city,
    address?.state,
    address?.postcode,
    address?.country,
  ]
    .filter(Boolean)
    .join(", ");
}

function mapParcel(
  item: SteadfastParcelItem,
  stateKey: SteadfastParcelStateKey,
): CourierBookingRow {
  return {
    consignmentId: String(item.consignment_id ?? ""),
    trackingCode: item.tracking_code ?? "",
    invoice: item.invoice ?? "",
    orderId: null,
    recipientName: item.recipient_name ?? "—",
    recipientPhone: item.recipient_phone ?? "—",
    recipientAddress: item.recipient_address ?? "—",
    codAmount: Number(item.cod_amount) || 0,
    status: item.delivery_status || item.status || stateKey,
    stateLabel: STATE_LABELS[stateKey],
    createdAt: item.created_at ?? "",
  };
}

const PER_PAGE = 20;

function first(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : "";
}

function pageOf(value: unknown): number {
  const page = Number(first(value));
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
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

  const item = await prisma.$transaction(async (tx) => {
    const created = await tx.receivedLog.create({
      data: {
        storeId: await getCurrentStoreId(),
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
          OR: [
            ...(invoice ? [{ invoice }] : []),
            ...(consignmentId ? [{ consignmentId }] : []),
            ...(trackingCode ? [{ trackingCode }] : []),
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
      type: input.stockRestored ? "restock" : "received",
      actor: input.scannedBy?.trim() || "System",
      message: `Parcel scanned in${invoice ? ` (${invoice})` : ""}${
        input.stockRestored ? " — stock restored" : ""
      }.`,
    });
  }

  return item;
}

export async function reconcileCourierStatuses(limit = 20) {
  const bookings = await prisma.courierBooking.findMany({
    where: {
      consignmentId: { not: null },
      orderId: { not: null },
      status: { in: ["booked", "linked"] },
    },
    orderBy: { lastSyncedAt: "asc" },
    take: Math.min(Math.max(limit, 1), 50),
  });

  let updated = 0;
  let failed = 0;

  for (const booking of bookings) {
    try {
      const tracking = await getSteadfastTrackingStatus(
        "cid",
        booking.consignmentId!,
      );
      await prisma.courierBooking.updateMany({
        where: { id: booking.id },
        data: {
          lastStatus: tracking.deliveryStatus,
          lastSyncedAt: new Date(),
          trackingCode: tracking.trackingCode ?? booking.trackingCode,
        },
      });

      if (booking.orderId) {
        await wooWrite(`/orders/${booking.orderId}`, "PUT", {
          meta_data: [
            { key: STATUS_META, value: tracking.deliveryStatus },
            { key: TRACKING_META, value: tracking.trackingCode ?? booking.trackingCode ?? "" },
          ],
        });
        if ((booking.lastStatus ?? "") !== (tracking.deliveryStatus ?? "")) {
          await recordOrderTimeline({
            orderId: booking.orderId,
            type: "tracking",
            actor: "SteadFast",
            message: `SteadFast status: ${tracking.deliveryStatus || "updated"}.`,
          });
        }
      }
      updated += 1;
    } catch {
      failed += 1;
    }
  }

  return { checked: bookings.length, updated, failed };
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

  const storeId =
    getContextRole() === "admin" ? null : await getCurrentStoreId();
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

    return matchedRows.map((row) => {
      const claim =
        byConsignment.get(row.consignmentId) ?? byInvoice.get(row.invoice);
      if (!claim) return row;
      return {
        ...row,
        webhookStatus: claim.lastStatus ?? row.webhookStatus,
        orderId: claim.orderId ?? row.orderId ?? null,
      };
    });
  } catch {
    return rows;
  }
}

export async function getCourierBookingsData(
  filter: CourierStateFilter = "all",
  page = 1,
): Promise<CourierBookingsPageData> {
  const { currencySymbol } = getCurrencyDisplay();
  const warnings: string[] = [];

  const [balanceResult, statesResult] = await Promise.allSettled([
    getSteadfastBalance(),
    getSteadfastParcelStates(),
  ]);

  const balance =
    balanceResult.status === "fulfilled" ? balanceResult.value : null;
  const states =
    statesResult.status === "fulfilled" ? statesResult.value : EMPTY_STATES;

  if (balanceResult.status === "rejected" || statesResult.status === "rejected") {
    warnings.push("Some SteadFast summary metrics could not be loaded.");
  }

  if (filter === "pending") {
    const list = await getSteadfastParcelsByState("delivery_processing", page);
    const rows = (list.data ?? [])
      .filter(isPendingParcel)
      .map((item) => ({
        ...mapParcel(item, "delivery_processing"),
        stateLabel: "Pending",
      }));

    return {
      balance,
      states,
      bookings: await attachWebhookStatus(rows),
      filter: "pending",
      page: list.meta?.current_page ?? page,
      totalPages: list.meta?.last_page ?? 1,
      totalResults: list.meta?.total ?? rows.length,
      currencySymbol,
      warnings,
    };
  }

  if (filter !== "all") {
    const list = await getSteadfastParcelsByState(filter, page);
    return {
      balance,
      states,
      bookings: await attachWebhookStatus(
        (list.data ?? []).map((item) => mapParcel(item, filter)),
      ),
      filter,
      page: list.meta?.current_page ?? page,
      totalPages: list.meta?.last_page ?? 1,
      totalResults: list.meta?.total ?? list.data?.length ?? 0,
      currencySymbol,
      warnings,
    };
  }

  const activeStates: SteadfastParcelStateKey[] = [
    "in_review",
    "delivery_processing",
    "cod_processing",
    "return_requests",
  ];
  const stateLists = await Promise.allSettled(
    activeStates.map((state) => getSteadfastParcelsByState(state, 1)),
  );

  const combinedByConsignment = new Map<string, CourierBookingRow>();
  stateLists.forEach((result, index) => {
    if (result.status === "fulfilled") {
      const stateKey = activeStates[index];
      for (const item of result.value.data ?? []) {
        const row = mapParcel(item, stateKey);
        const key =
          row.consignmentId ||
          row.invoice ||
          `${row.recipientPhone}:${row.createdAt}`;
        const existing = combinedByConsignment.get(key);
        if (!existing || stateKey === "return_requests") {
          combinedByConsignment.set(key, row);
        }
      }
    }
  });

  const combined = await attachWebhookStatus(
    Array.from(combinedByConsignment.values()),
  );

  combined.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  return {
    balance,
    states,
    bookings: combined,
    filter: "all",
    page: 1,
    totalPages: 1,
    totalResults: combined.length,
    currencySymbol,
    warnings,
  };
}

export async function getUnbookedWooOrders(): Promise<UnbookedWooOrder[]> {
  const availability = await resolveIntegrationAvailability();
  if (!availability.wooConfigured) return [];

  const perPage = 100;
  const maxPages = 10;
  const maxResults = 500;
  const results: UnbookedWooOrder[] = [];

  try {
    for (let page = 1; page <= maxPages; page++) {
      const { orders } = await getOrdersPage({
        page,
        perPage,
        status: "processing",
      });
      if (orders.length === 0) break;

      const storeId = await getCurrentStoreId();
      const invoices = orders.flatMap((order) => {
        const number = order.number || String(order.id);
        return [number, storeInvoice(storeId, number)];
      });
      const bookedClaims = invoices.length
        ? await prisma.courierBooking.findMany({
            where: {
              invoice: { in: invoices },
              ...(storeId ? { storeId } : {}),
              consignmentId: { not: null },
            },
            select: { invoice: true },
          })
        : [];
      const bookedInvoices = new Set(
        bookedClaims.map((claim) => orderNumberFromInvoice(claim.invoice ?? "")),
      );

      for (const order of orders) {
        if (results.length >= maxResults) break;

        const invoice = order.number || String(order.id);
        if (metaValue(order, CONSIGNMENT_META)) continue;
        if (metaValue(order, "steadfast_consignment_id")) continue;
        if (bookedInvoices.has(invoice)) continue;

        results.push({
          id: order.id,
          number: invoice,
          customerName: customerName(order),
          phone: normalizeBdPhone(order.billing?.phone),
          address: customerAddress(order),
          codAmount: fromPaisa(orderCodCapPaisa(order)),
          dateCreated: order.date_created,
        });
      }

      if (results.length >= maxResults) break;
      if (orders.length < perPage) break;
    }

    return results;
  } catch {
    return [];
  }
}

export async function trackParcel(
  mode: "cid" | "invoice" | "tracking",
  q: string,
) {
  const query = q.trim();
  const storeId = await getCurrentStoreId();
  const invoiceCandidates =
    mode === "invoice"
      ? Array.from(new Set([query, storeInvoice(storeId, query)]))
      : [query];
  const local = query
    ? await prisma.courierBooking.findFirst({
        where:
          mode === "cid"
            ? { consignmentId: query }
            : mode === "invoice"
              ? { invoice: { in: invoiceCandidates } }
              : { trackingCode: query },
        select: {
          invoice: true,
          consignmentId: true,
          trackingCode: true,
          lastStatus: true,
        },
      })
    : null;

  if (local?.lastStatus) {
    const split = splitTrackingStatus(local.lastStatus);
    let steps: SteadfastTrackingStep[] = [];

    if (mode === "invoice") {
      try {
        const live = await getSteadfastTrackingStatus(
          "invoice",
          local.invoice || query,
        );
        steps = live.steps;
      } catch {
        steps = [];
      }
    }

    return {
      query,
      mode,
      deliveryStatus: split.deliveryStatus,
      returnStatus: split.returnStatus,
      consignmentId: local.consignmentId ?? undefined,
      trackingCode: local.trackingCode ?? undefined,
      invoice: local.invoice ?? undefined,
      steps,
    };
  }

  if (mode === "invoice" && invoiceCandidates.length > 1) {
    try {
      return await getSteadfastTrackingStatus("invoice", invoiceCandidates[1]);
    } catch {
      // Fall through to the plain (old booking) invoice lookup.
    }
  }
  return getSteadfastTrackingStatus(mode, query);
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
    const claims = await prisma.courierBooking.findMany({
      where: {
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
      select: {
        invoice: true,
        consignmentId: true,
        trackingCode: true,
        orderId: true,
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
        byInvoice.get(item.invoice ?? "") ??
        byConsignment.get(item.consignmentId) ??
        byTracking.get(item.trackingCode ?? "");
      const plainInvoice = item.invoice
        ? orderNumberFromInvoice(item.invoice)
        : "";
      const fallback =
        !claim && /^\d+$/.test(plainInvoice) ? Number(plainInvoice) : null;
      return { ...item, orderId: claim ?? fallback ?? null };
    });
  } catch {
    return items;
  }
}

export async function listReturnRequests(page = 1) {
  const items = await enrichReturnOrderIds(await getSteadfastReturnRequests(page));
  const storeId =
    getContextRole() === "admin" ? null : await getCurrentStoreId();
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

export async function createSteadfastOrder(
  rawInput: SteadfastCreateOrderInput,
  options: { allowActive?: boolean } = {},
): Promise<SteadfastCreateOrderResult> {
  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  const input = {
    ...rawInput,
    invoice: storeInvoice(bookingStoreId, rawInput.invoice),
  };
  const existing = await prisma.courierBooking.findFirst({
    where: {
      invoice: {
        in: Array.from(
          new Set([input.invoice, orderNumberFromInvoice(input.invoice)]),
        ),
      },
      storeId: bookingStoreId,
    },
    orderBy: { updatedAt: "desc" },
    select: { consignmentId: true, trackingCode: true, status: true },
  });
  // A failed claim with no consignment may retry with the same invoice:
  // SteadFast refuses duplicate invoices, so a retry cannot double-book.
  if (existing && !(existing.status === "failed" && !existing.consignmentId)) {
    throw createAppError(
      `Invoice ${input.invoice} is already ${existing.status}${
        existing.consignmentId ? ` (${existing.consignmentId})` : ""
      }.`,
      409,
    );
  }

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
        invoice: { not: input.invoice },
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

  const claim = await prisma.courierBooking.findFirst({
    where: { invoice: input.invoice, storeId: bookingStoreId },
    select: { id: true },
  });
  if (claim) {
    await prisma.courierBooking.updateMany({
      where: { id: claim.id },
      data: { orderId: input.orderId ?? null, status: "pending", error: null },
    });
  } else {
    await prisma.courierBooking.create({
      data: {
        storeId: bookingStoreId,
        invoice: input.invoice,
        orderId: input.orderId ?? null,
        status: "pending",
      },
    });
  }

  let data: Record<string, unknown>;
  try {
    data = await steadfastWrite<Record<string, unknown>>("/create_order", {
      invoice: input.invoice,
      recipient_name: input.recipientName,
      recipient_phone: phone,
      recipient_address: address,
      cod_amount: input.codAmount,
      note: input.note ?? "",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Booking failed";
    await prisma.courierBooking.updateMany({
      where: { invoice: input.invoice, storeId: bookingStoreId, status: "pending" },
      data: { status: "failed", error: message },
    });
    await prisma.activityLog.create({
      data: {
        actor: "System",
        action: "SteadFast booking failed",
        entity: "courier",
        entityId: String(input.orderId ?? input.invoice),
        meta: { detail: message, invoice: input.invoice },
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
    await prisma.courierBooking.updateMany({
      where: { invoice: input.invoice, storeId: bookingStoreId },
      data: { status: "failed", error: msg },
    });
    throw createAppError(`SteadFast booking failed: ${msg}`, 502);
  }

  await prisma.courierBooking.updateMany({
    where: { invoice: input.invoice, storeId: bookingStoreId },
    data: {
      status: "booked",
      consignmentId,
      trackingCode: trackingCode || null,
      error: null,
    },
  });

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
  actor?: string,
): Promise<SteadfastCreateOrderResult> {
  if (!input.orderId) {
    throw createAppError("Order ID is required to resend a parcel.", 422);
  }
  return withOrderBookingLock(input.orderId, () =>
    resendSteadfastOrderLocked(input, actor),
  );
}

async function resendSteadfastOrderLocked(
  input: SteadfastCreateOrderInput,
  actor?: string,
): Promise<SteadfastCreateOrderResult> {
  if (!input.orderId) {
    throw createAppError("Order ID is required to resend a parcel.", 422);
  }

  const bookingStoreId = (await getCurrentStoreId()) ?? 0;
  const conditions: Array<Record<string, unknown>> = [
    { orderId: input.orderId, storeId: bookingStoreId },
  ];
  if (input.originalInvoice?.trim()) {
    const original = input.originalInvoice.trim();
    conditions.push({
      storeId: bookingStoreId,
      invoice: {
        in: Array.from(
          new Set([original, storeInvoice(bookingStoreId, original)]),
        ),
      },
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

  const booking = await createSteadfastOrder(input, {
    allowActive: Boolean(input.force),
  });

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
    actor,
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
      const booking = await bookSteadfastForOrder(order, undefined, {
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
    invoice: storeInvoice(bookingStoreId, item.invoice),
  }));
  const invoices = items
    .map((item) => item.invoice.trim())
    .filter(Boolean);

  const existing = invoices.length
    ? await prisma.courierBooking.findMany({
        where: { invoice: { in: invoices }, storeId: bookingStoreId },
        select: { invoice: true, status: true, consignmentId: true },
      })
    : [];

  const retryable = new Set(
    existing
      .filter(
        (row) =>
          !row.consignmentId &&
          row.status === "failed",
      )
      .map((row) => row.invoice),
  );

  if (retryable.size > 0) {
    await prisma.courierBooking.deleteMany({
      where: {
        invoice: { in: Array.from(retryable) },
        storeId: bookingStoreId,
      },
    });
  }

  const blocked = new Map(
    existing
      .filter((row) => !retryable.has(row.invoice))
      .map((row) => [row.invoice, row]),
  );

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
  await Promise.all(
    orderIds.map(async (orderId) => {
      try {
        codCapByOrderId.set(orderId, orderCodCapPaisa(await getOrderById(orderId)));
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

    const already = blocked.get(invoice);
    if (already) {
      results.push({
        invoice,
        status: "error",
        error: `Invoice ${invoice} is already ${already.status}.`,
      });
      continue;
    }

    if (seenInvoices.has(invoice)) {
      results.push({
        invoice,
        status: "error",
        error: `Duplicate invoice ${invoice} in the same bulk request.`,
      });
      continue;
    }
    seenInvoices.add(invoice);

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

  await prisma.courierBooking.createMany({
    data: pending.map(({ item, payload }) => ({
      storeId: bookingStoreId,
      invoice: payload.invoice,
      orderId: item.orderId ?? null,
      status: "pending",
    })),
    skipDuplicates: true,
  });

  let response: { data?: unknown };
  const inserted = await prisma.courierBooking.findMany({
    where: {
      invoice: { in: pending.map(({ payload }) => payload.invoice) },
      storeId: bookingStoreId,
      status: "pending",
      consignmentId: null,
    },
    select: { invoice: true },
  });
  const insertedSet = new Set(inserted.map((row) => row.invoice));

  const toSend = pending.filter(({ payload }) =>
    insertedSet.has(payload.invoice),
  );
  for (const { payload } of pending) {
    if (!insertedSet.has(payload.invoice)) {
      results.push({
        invoice: payload.invoice,
        status: "error",
        error: "This invoice is already being booked.",
      });
    }
  }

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
    await prisma.courierBooking.updateMany({
      where: {
        invoice: { in: toSend.map(({ payload }) => payload.invoice) },
        storeId: bookingStoreId,
        consignmentId: null,
      },
      data: { status: "failed", error: message },
    });
    throw error;
  }

  const rows = Array.isArray(response.data) ? response.data : [];
  const byInvoice = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const invoice = String(record.invoice ?? "").trim();
    if (invoice) byInvoice.set(invoice, record);
  }

  for (const { payload } of toSend) {
    const invoice = payload.invoice;
    const row = byInvoice.get(invoice);

    if (!row) {
      const error = "SteadFast did not return a result for this invoice.";
      results.push({ invoice, status: "error", error });
      await prisma.courierBooking.updateMany({
        where: { invoice, storeId: bookingStoreId },
        data: { status: "failed", error },
      });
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
      await prisma.courierBooking.updateMany({
        where: { invoice, storeId: bookingStoreId },
        data: {
          status: "booked",
          consignmentId,
          trackingCode: trackingCode || null,
          error: null,
          lastStatus: "in_review",
        },
      });
    } else {
      const message = error || "SteadFast rejected this parcel.";
      results.push({ invoice, status: "error", error: message });
      await prisma.courierBooking.updateMany({
        where: { invoice, storeId: bookingStoreId },
        data: { status: "failed", error: message },
      });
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

  const invoice = input.invoice?.trim();
  const trackingCode = input.trackingCode?.trim();
  let returnOrderId: number | null = null;
  if (invoice || consignmentId || trackingCode) {
    returnOrderId = await prisma.courierBooking
      .findFirst({
        where: {
          OR: [
            ...(invoice ? [{ invoice }] : []),
            ...(consignmentId ? [{ consignmentId }] : []),
            ...(trackingCode ? [{ trackingCode }] : []),
          ],
        },
        select: { orderId: true },
      })
      .then((claim) => claim?.orderId ?? null)
      .catch(() => null);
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
      address_id: input.addressId ?? getSteadfastPickupAddressId(),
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
  actor?: string,
  options: { manual?: boolean } = {},
): Promise<SteadfastBookingResult> {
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
  const invoice = storeInvoice(
    bookingStoreId,
    order.number ?? String(order.id),
  );
  const claim = await prisma.courierBooking.findFirst({
    where: {
      invoice: {
        in: Array.from(new Set([invoice, orderNumberFromInvoice(invoice)])),
      },
      storeId: bookingStoreId,
    },
    orderBy: { updatedAt: "desc" },
    select: { status: true, consignmentId: true, updatedAt: true },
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
  if (claim?.status === "failed" || claim?.status === "pending") {
    try {
      const existing = await getSteadfastTrackingStatus("invoice", invoice);
      if (existing?.consignmentId) {
        await prisma.courierBooking.updateMany({
          where: { invoice, storeId: bookingStoreId },
          data: {
            status: "booked",
            consignmentId: existing.consignmentId,
            trackingCode: existing.trackingCode || null,
          },
        });
        await recordOrderTimeline({
          orderId: order.id,
          type: "booking",
          actor,
          message: `Parcel booked (${existing.consignmentId}).`,
        });
        return {
          booked: true,
          consignmentId: existing.consignmentId,
        };
      }
    } catch {
      // No existing parcel; safe to retry.
    }
    await prisma.courierBooking.deleteMany({
      where: { invoice, storeId: bookingStoreId },
    });
  }

  const billing = order.billing ?? order.shipping;
  const phone = billing?.phone ?? "";
  const address = customerAddress(order);

  if (!phone || !address) {
    return {
      booked: false,
      reason: "Order is missing a phone number or address.",
    };
  }

  const codAmount = fromPaisa(orderCodCapPaisa(order));

  const booking = await createSteadfastOrder({
    invoice,
    orderId: order.id,
    recipientName: customerName(order),
    recipientPhone: phone,
    recipientAddress: address,
    codAmount,
    note: (order.customer_note ?? "").slice(0, 480),
  });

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
    actor,
    message: `Parcel booked (${booking.consignmentId}).`,
  });

  return { booked: true, consignmentId: booking.consignmentId };
}
