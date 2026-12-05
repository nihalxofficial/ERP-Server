import {
  getCurrencyDisplay,
  getSteadfastStatus,
  getWooCommerceStatus,
  isSteadfastAutoBookEnabled,
} from "../../config/env";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastParcelsByState,
  getSteadfastParcelStates,
  getSteadfastReturnRequests,
  getSteadfastTrackingStatus,
  steadfastWrite,
} from "../../utils/steadfast";
import { getOrderById, getOrdersPage, wooWrite } from "../../utils/woocommerce";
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
  SteadfastReturnRequestInput,
  SteadfastReturnRequestItem,
  UnbookedWooOrder,
  WooOrder,
  WooOrderMeta,
} from "../../types";

const CONSIGNMENT_META = "_steadfast_consignment_id";
const TRACKING_META = "_steadfast_tracking_code";
const STATUS_META = "_steadfast_status";

const STATE_LABELS: Record<SteadfastParcelStateKey, string> = {
  in_review: "In Review",
  delivery_processing: "Delivery Processing",
  cod_processing: "COD Processing",
  return_requests: "Return Requests",
};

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

function customerName(order: WooOrder): string {
  const billing = order.billing ?? order.shipping;
  const name = [billing?.first_name, billing?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || billing?.company || "Customer";
}

function customerAddress(order: WooOrder): string {
  const billing = order.billing ?? order.shipping;
  return [
    billing?.address_1,
    billing?.address_2,
    billing?.city,
    billing?.state,
    billing?.postcode,
    billing?.country,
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

export async function listCancelRequests(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const status = first(query.status);
  const page = pageOf(query.page);
  const where = {
    ...(q
      ? {
          OR: [
            { invoice: { contains: q, mode: "insensitive" as const } },
            {
              consignmentId: { contains: q, mode: "insensitive" as const },
            },
            { reason: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(["requested", "approved", "rejected", "completed"].includes(status)
      ? { status }
      : {}),
  };
  const totalResults = await prisma.cancelRequest.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.cancelRequest.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (currentPage - 1) * PER_PAGE,
    take: PER_PAGE,
  });

  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    })),
    filters: {
      q,
      status: ["requested", "approved", "rejected", "completed"].includes(
        status,
      )
        ? status
        : "all",
      page: currentPage,
    },
    page: currentPage,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
  };
}

export async function createCancelRequest(input: {
  orderId?: number | null;
  consignmentId?: string;
  invoice?: string;
  reason: string;
  requestedBy?: string;
  requestedById?: string;
  note?: string;
}) {
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new Error("Cancel reason is required.");
  const item = await prisma.cancelRequest.create({
    data: {
      orderId: input.orderId ?? null,
      consignmentId: input.consignmentId?.trim() || null,
      invoice: input.invoice?.trim() || null,
      reason,
      requestedBy: input.requestedBy?.trim() || null,
      note: input.note?.trim() || null,
    },
  });
  await recordCourierChange({
    orderId: input.orderId ?? null,
    consignmentId: input.consignmentId,
    invoice: input.invoice,
    type: "cancel_request",
    newValue: "requested",
    note: reason,
    actorName: input.requestedBy,
    actorId: input.requestedById,
  });
  return item;
}

export async function updateCancelRequest(
  id: number,
  input: { status: string; note?: string; actorName?: string; actorId?: string },
) {
  const status = String(input.status ?? "").trim();
  if (!["requested", "approved", "rejected", "completed"].includes(status)) {
    throw new Error("Invalid cancel request status.");
  }
  const item = await prisma.cancelRequest.update({
    where: { id },
    data: { status, note: input.note?.trim() || null },
  });
  await recordCourierChange({
    orderId: item.orderId,
    consignmentId: item.consignmentId ?? undefined,
    invoice: item.invoice ?? undefined,
    type: "cancel_request_status",
    oldValue: item.status,
    newValue: status,
    note: input.note,
    actorName: input.actorName,
    actorId: input.actorId,
  });
  return item;
}

export async function recordCourierChange(input: {
  orderId?: number | null;
  consignmentId?: string;
  invoice?: string;
  type: string;
  oldValue?: string;
  newValue?: string;
  note?: string;
  actorId?: string;
  actorName?: string;
}) {
  const log = await prisma.courierChangeLog.create({
    data: {
      orderId: input.orderId ?? null,
      consignmentId: input.consignmentId?.trim() || null,
      invoice: input.invoice?.trim() || null,
      type: input.type,
      oldValue: input.oldValue?.trim() || null,
      newValue: input.newValue?.trim() || null,
      note: input.note?.trim() || null,
      actorId: input.actorId?.trim() || null,
      actorName: input.actorName?.trim() || null,
    },
  });
  await prisma.activityLog.create({
    data: {
      actor: input.actorName?.trim() || null,
      actorId: input.actorId?.trim() || null,
      action: `courier_${input.type}`,
      entity: "courier",
      entityId: input.invoice || input.consignmentId || String(log.id),
      meta: {
        oldValue: input.oldValue ?? null,
        newValue: input.newValue ?? null,
        note: input.note ?? null,
      },
    },
  });
  return log;
}

export async function listCourierChanges(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const type = first(query.type);
  const page = pageOf(query.page);
  const where = {
    ...(q
      ? {
          OR: [
            { invoice: { contains: q, mode: "insensitive" as const } },
            {
              consignmentId: { contains: q, mode: "insensitive" as const },
            },
            { note: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(type && type !== "all" ? { type } : {}),
  };
  const totalResults = await prisma.courierChangeLog.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.courierChangeLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (currentPage - 1) * PER_PAGE,
    take: PER_PAGE,
  });
  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
    })),
    filters: { q, type: type || "all", page: currentPage },
    page: currentPage,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
  };
}

export async function listReceivedLogs(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const page = pageOf(query.page);
  const where = q
    ? {
        OR: [
          { invoice: { contains: q, mode: "insensitive" as const } },
          {
            consignmentId: { contains: q, mode: "insensitive" as const },
          },
          {
            receiverName: { contains: q, mode: "insensitive" as const },
          },
        ],
      }
    : {};
  const totalResults = await prisma.receivedLog.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.receivedLog.findMany({
    where,
    orderBy: { receivedAt: "desc" },
    skip: (currentPage - 1) * PER_PAGE,
    take: PER_PAGE,
  });
  return {
    items: items.map((item) => ({
      ...item,
      receivedAt: item.receivedAt.toISOString(),
      createdAt: item.createdAt.toISOString(),
    })),
    filters: { q, page: currentPage },
    page: currentPage,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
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
  const item = await prisma.receivedLog.create({
    data: {
      consignmentId: input.consignmentId?.trim() || null,
      trackingCode: input.trackingCode?.trim() || null,
      invoice: input.invoice?.trim() || null,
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
    await prisma.expense.create({
      data: {
        date: new Date(),
        category: "Return",
        amount: returnCharge,
        referenceId: input.invoice || input.consignmentId || null,
        note: "Return charge from received scan",
        createdBy: input.scannedBy?.trim() || null,
      },
    });
  }

  await recordCourierChange({
    orderId: input.orderId ?? null,
    consignmentId: input.consignmentId,
    invoice: input.invoice,
    type: "received",
    newValue: input.receiverName,
    note: input.note,
    actorName: input.scannedBy,
    actorId: input.scannedById,
  });

  return item;
}

export async function listParcelHistory(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const page = pageOf(query.page);
  const where = q
    ? {
        OR: [
          { invoice: { contains: q, mode: "insensitive" as const } },
          {
            consignmentId: { contains: q, mode: "insensitive" as const },
          },
          {
            recipientName: { contains: q, mode: "insensitive" as const },
          },
        ],
      }
    : {};
  const totalResults = await prisma.courierParcelHistory.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.courierParcelHistory.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    skip: (currentPage - 1) * PER_PAGE,
    take: PER_PAGE,
  });
  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    })),
    filters: { q, page: currentPage },
    page: currentPage,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
  };
}

export async function recordParcelHistory(order: WooOrder) {
  const consignmentId = metaValue(order, CONSIGNMENT_META);
  if (!consignmentId) return null;
  const status = metaValue(order, STATUS_META) || order.status;
  const trackingCode = metaValue(order, TRACKING_META);
  return prisma.courierParcelHistory.upsert({
    where: { consignmentId },
    update: {
      trackingCode: trackingCode || null,
      invoice: order.number || String(order.id),
      orderId: order.id,
      status,
      state: order.status,
      codAmount: Number(order.total) || 0,
      recipientName: customerName(order),
      recipientPhone: (order.billing?.phone ?? "").trim() || null,
      payload: order as unknown as object,
    },
    create: {
      consignmentId,
      trackingCode: trackingCode || null,
      invoice: order.number || String(order.id),
      orderId: order.id,
      status,
      state: order.status,
      codAmount: Number(order.total) || 0,
      recipientName: customerName(order),
      recipientPhone: (order.billing?.phone ?? "").trim() || null,
      payload: order as unknown as object,
    },
  });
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

  if (filter !== "all") {
    const list = await getSteadfastParcelsByState(filter, page);
    return {
      balance,
      states,
      bookings: (list.data ?? []).map((item) => mapParcel(item, filter)),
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
  ];
  const stateLists = await Promise.allSettled(
    activeStates.map((state) => getSteadfastParcelsByState(state, 1)),
  );

  const combined: CourierBookingRow[] = [];
  stateLists.forEach((result, index) => {
    if (result.status === "fulfilled") {
      const stateKey = activeStates[index];
      combined.push(
        ...(result.value.data ?? []).map((item) => mapParcel(item, stateKey)),
      );
    }
  });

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
  if (!getWooCommerceStatus().configured) return [];

  try {
    const { orders } = await getOrdersPage({
      page: 1,
      perPage: 50,
      status: "processing",
    });

    return orders
      .filter(
        (order) =>
          !metaValue(order, CONSIGNMENT_META) &&
          !metaValue(order, "steadfast_consignment_id"),
      )
      .map((order) => ({
        id: order.id,
        number: order.number || String(order.id),
        customerName: customerName(order),
        phone: (order.billing?.phone ?? "").trim(),
        address: customerAddress(order),
        codAmount: Number(order.total) || 0,
        dateCreated: order.date_created,
      }));
  } catch {
    return [];
  }
}

export async function trackParcel(
  mode: "cid" | "invoice" | "tracking",
  q: string,
) {
  return getSteadfastTrackingStatus(mode, q);
}

export async function listReturnRequests(page = 1) {
  return getSteadfastReturnRequests(page);
}

export async function createSteadfastOrder(
  input: SteadfastCreateOrderInput,
): Promise<SteadfastCreateOrderResult> {
  const data = await steadfastWrite<Record<string, unknown>>("/create_order", {
    invoice: input.invoice,
    recipient_name: input.recipientName,
    recipient_phone: input.recipientPhone,
    recipient_address: input.recipientAddress,
    cod_amount: input.codAmount,
    note: input.note ?? "",
  });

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
    throw new Error(`SteadFast booking failed: ${msg}`);
  }

  return { consignmentId, trackingCode, status };
}

export async function createSteadfastBulkOrders(
  items: SteadfastCreateOrderInput[],
) {
  const payload = items.map((item) => ({
    invoice: item.invoice,
    recipient_name: item.recipientName,
    recipient_phone: item.recipientPhone,
    recipient_address: item.recipientAddress,
    cod_amount: item.codAmount,
    note: item.note ?? "",
  }));

  const data = await steadfastWrite<
    Array<Record<string, unknown>> | { data?: Array<Record<string, unknown>> }
  >("/create_order/bulk-order/extended", { data: payload });

  const rows = Array.isArray(data) ? data : (data.data ?? []);
  const results = rows.map((row) => {
    const ok = String(row.status ?? "") === "success";
    return {
      invoice: String(row.invoice ?? ""),
      status: ok ? "success" : "error",
      consignmentId: row.consignment_id ? String(row.consignment_id) : undefined,
      trackingCode: row.tracking_code ? String(row.tracking_code) : undefined,
      error: ok
        ? undefined
        : String(row.error ?? row.message ?? "Booking failed"),
    };
  });

  return {
    total: results.length,
    succeeded: results.filter((item) => item.status === "success").length,
    failed: results.filter((item) => item.status !== "success").length,
    results,
  };
}

export async function createSteadfastReturnRequest(
  input: SteadfastReturnRequestInput,
): Promise<SteadfastReturnRequestItem> {
  const payload: Record<string, string> = {};

  if (input.consignmentId?.trim()) {
    payload.consignment_id = input.consignmentId.trim();
  } else if (input.invoice?.trim()) {
    payload.invoice = input.invoice.trim();
  } else if (input.trackingCode?.trim()) {
    payload.tracking_code = input.trackingCode.trim();
  }
  if (input.reason?.trim()) payload.reason = input.reason.trim();

  const data = await steadfastWrite<Record<string, unknown>>(
    "/create_return_request",
    payload,
  );

  return {
    id: Number(data.id) || 0,
    consignmentId: String(data.consignment_id ?? payload.consignment_id ?? ""),
    reason: String(data.reason ?? payload.reason ?? "—"),
    status: String(data.status ?? "pending"),
    createdAt: String(data.created_at ?? new Date().toISOString()),
  };
}

export async function createSteadfastPickupRequest(
  input: SteadfastPickupRequestInput,
): Promise<{ status: string; message: string }> {
  const data = await steadfastWrite<Record<string, unknown>>(
    "/create_pickup_request",
    {
      address: input.address.trim(),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    },
  );

  return {
    status: String(data.status ?? "success"),
    message: String(data.message ?? "Pickup request submitted."),
  };
}

export interface SteadfastBookingResult {
  booked: boolean;
  consignmentId?: string;
  reason?: string;
}

export async function bookSteadfastForOrder(
  orderOrId: WooOrder | number,
): Promise<SteadfastBookingResult> {
  if (!isSteadfastAutoBookEnabled()) {
    return { booked: false, reason: "Auto-book is disabled." };
  }

  if (!getSteadfastStatus().configured) {
    return { booked: false, reason: "SteadFast is not configured." };
  }

  const order =
    typeof orderOrId === "number"
      ? await getOrderById(orderOrId)
      : orderOrId;

  if (metaValue(order, CONSIGNMENT_META)) {
    return { booked: false, reason: "Order is already booked." };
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

  const total = Number(order.total) || 0;
  const paymentMethod = (order.payment_method ?? "").toLowerCase();
  const codAmount = paymentMethod && paymentMethod !== "cod" ? 0 : total;

  const booking = await createSteadfastOrder({
    invoice: order.number ?? String(order.id),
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
    throw new Error(
      `Booked consignment ${booking.consignmentId}, but could not save it to the order: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return { booked: true, consignmentId: booking.consignmentId };
}
