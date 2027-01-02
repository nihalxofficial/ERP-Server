import { getCurrencyDisplay, getStoreTimeZone } from "../../config/env";
import { fromPaisa, orderCodCapPaisa } from "../../utils/money";
import { lineItemSize } from "../../utils/order-meta";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import {
  bookSteadfastForOrder,
  findRecentDuplicateCounts,
  listPendingParcelInvoices,
  listReturnRequests,
} from "../courier/courier.service";
import { syncOrderStock } from "../products/order-stock.service";
import {
  assertAssigneeStoreAccess,
  getCurrentStoreId,
} from "../stores/stores.service";
import {
  listOrderTimeline,
  recordOrderTimeline,
} from "./orderTimeline.service";
import { notifyEvent } from "../notifications/notifications.service";
import {
  formatAnomalousOrdersWarning,
  getOrderById,
  getOrderNotes,
  getOrdersPage,
  getOrderStatusTotals,
  getSalesReport,
  wooWrite,
} from "../../utils/woocommerce";
import type {
  DashboardRangeKey,
  OrderBulkResult,
  OrderBulkUpdateInput,
  OrderDetail,
  OrderLineItemView,
  OrderListFilters,
  OrderListItem,
  OrderListPageData,
  OrderNoteInput,
  OrderNoteView,
  OrderSortKey,
  OrderStats,
  OrderStatusTotal,
  OrderUpdateInput,
  WooOrder,
  WooOrderNote,
} from "../../types";

const PER_PAGE = 20;

const RANGE_LABELS: Record<DashboardRangeKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  "7days": "Last 7 days",
  "30days": "Last 30 days",
  "6months": "Last 6 months",
  "1year": "Last 12 months",
  all: "All time",
};

const SORT_OPTIONS: Record<
  OrderSortKey,
  { orderby: string; order: "asc" | "desc" }
> = {
  "date-desc": { orderby: "date", order: "desc" },
  "date-asc": { orderby: "date", order: "asc" },
  "id-desc": { orderby: "id", order: "desc" },
  "id-asc": { orderby: "id", order: "asc" },
  "modified-desc": { orderby: "modified", order: "desc" },
};

function dateKeyInTimeZone(timeZone: string, date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addDays(dateKey: string, days: number): string {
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

function resolveOrderRange(key: DashboardRangeKey, todayKey: string) {
  if (key === "yesterday") {
    const day = addDays(todayKey, -1);
    return { key, startDate: day, endDate: day, label: RANGE_LABELS[key] };
  }

  const startDate =
    key === "today"
      ? todayKey
      : key === "7days"
        ? addDays(todayKey, -6)
        : key === "30days"
          ? addDays(todayKey, -29)
          : key === "6months"
            ? firstDayMonthsAgo(todayKey, 5)
            : key === "1year"
              ? addDays(todayKey, -364)
              : "2020-01-01";

  return {
    key,
    startDate,
    endDate: todayKey,
    label: RANGE_LABELS[key],
  };
}

function formatOrderDate(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return value.slice(0, 10);
  }
}

function formatUpdatedAt(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function metaValue(order: WooOrder, key: string): string {
  const entry = (order.meta_data ?? []).find((item) => item.key === key);
  return entry && entry.value !== undefined && entry.value !== null
    ? String(entry.value)
    : "";
}

function customerName(order: WooOrder): string {
  const billing = order.billing;
  const shipping = order.shipping;
  const name = [
    billing?.first_name || shipping?.first_name,
    billing?.last_name || shipping?.last_name,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || billing?.email || "Guest";
}

function mapOrderListItem(order: WooOrder, timeZone: string): OrderListItem {
  const billing = order.billing;
  const shipping = order.shipping;
  const items = (order.line_items ?? []).reduce(
    (sum, item) => sum + (item.quantity ?? 0),
    0,
  );

  return {
    id: order.id,
    number: order.number ?? String(order.id),
    customer: customerName(order),
    email: billing?.email ?? "",
    phone: billing?.phone || shipping?.phone || "",
    status: order.status,
    total: toNumber(order.total),
    items,
    date: order.date_created,
    dateLabel: formatOrderDate(order.date_created, timeZone),
    paymentMethod: order.payment_method_title ?? order.payment_method ?? "—",
    city: billing?.city || shipping?.city || "",
  };
}

function mapOrderDetail(
  order: WooOrder,
  notes: WooOrderNote[],
  currencySymbol: string,
  timeZone: string,
): OrderDetail {
  const billing = order.billing ?? {};
  const shipping = order.shipping ?? {};
  const pick = (
    key:
      | "first_name"
      | "last_name"
      | "company"
      | "phone"
      | "address_1"
      | "address_2"
      | "city"
      | "state"
      | "postcode"
      | "country",
  ) => billing[key] || shipping[key] || "";
  const address = [
    pick("address_1"),
    pick("address_2"),
    pick("city"),
    pick("state"),
    pick("postcode"),
    pick("country"),
  ]
    .filter(Boolean)
    .join(", ");

  const lineItems = order.line_items ?? [];
  const items: OrderLineItemView[] = lineItems.map((item, index) => ({
    id: index,
    name: item.name ?? `Product #${item.product_id}`,
    sku: item.sku ?? "",
    size: lineItemSize(item, order.meta_data, lineItems.length, index),
    quantity: item.quantity ?? 0,
    price: toNumber(item.price),
    subtotal: toNumber(item.subtotal ?? item.total),
    total: toNumber(item.total),
  }));
  const orderSize = Array.from(
    new Set(items.map((item) => item.size).filter(Boolean)),
  ).join(", ");

  const refundedTotal = (order.refunds ?? []).reduce(
    (sum, refund) => sum + Math.abs(toNumber(refund?.total)),
    0,
  );

  const noteItems: OrderNoteView[] = [...notes]
    .sort(
      (a, b) =>
        new Date(b.date_created).getTime() -
        new Date(a.date_created).getTime(),
    )
    .map((note) => ({
      id: note.id,
      note: note.note,
      dateLabel: formatOrderDate(note.date_created, timeZone),
      customerNote: Boolean(note.customer_note),
    }));

  return {
    id: order.id,
    number: order.number ?? String(order.id),
    status: order.status,
    total: toNumber(order.total),
    codCap: fromPaisa(orderCodCapPaisa(order)),
    subtotal: toNumber(order.subtotal),
    shippingTotal: toNumber(order.shipping_total),
    discountTotal: toNumber(order.discount_total),
    refundedTotal,
    paid: Boolean(order.date_paid),
    currency: order.currency ?? "",
    currencySymbol,
    dateLabel: formatOrderDate(order.date_created, timeZone),
    datePaidLabel: order.date_paid
      ? formatOrderDate(order.date_paid, timeZone)
      : "—",
    dateCompletedLabel: order.date_completed
      ? formatOrderDate(order.date_completed, timeZone)
      : "—",
    customerName: customerName(order),
    firstName: pick("first_name"),
    lastName: pick("last_name"),
    email: billing.email ?? "",
    phone: pick("phone"),
    company: pick("company"),
    address: address || "—",
    address1: pick("address_1"),
    address2: pick("address_2"),
    city: pick("city"),
    state: pick("state"),
    postcode: pick("postcode"),
    country: pick("country"),
    paymentMethod:
      order.payment_method_title ?? order.payment_method ?? "—",
    paymentMethodId: order.payment_method ?? "",
    transactionId: order.transaction_id ?? "",
    customerNote: order.customer_note ?? "",
    productName: metaValue(order, "_erp_product_name") || items[0]?.name || "",
    invoice: metaValue(order, "_erp_invoice") || order.number || String(order.id),
    size: orderSize,
    items,
    courier: {
      consignmentId:
        metaValue(order, "_steadfast_consignment_id") ||
        metaValue(order, "steadfast_consignment_id"),
      trackingCode: metaValue(order, "_steadfast_tracking_code"),
      status: metaValue(order, "_steadfast_status"),
    },
    notes: noteItems,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Return requests live in SteadFast, not the ERP database, so pull their order
// ids directly (each page is enriched with the linked order id).
async function steadfastReturnOrderIds(): Promise<number[]> {
  const ids = new Set<number>();
  try {
    for (let page = 1; page <= 5; page += 1) {
      const items = await listReturnRequests(page);
      if (items.length === 0) break;
      for (const item of items) {
        if (item.orderId) ids.add(item.orderId);
      }
      if (items.length < 20) break;
    }
  } catch {
    // SteadFast unavailable: fall back to whatever other sources have.
  }
  return Array.from(ids);
}

// Pending SteadFast parcels are the delivery_processing entries whose
// delivery_status is "pending". SteadFast exposes no order id, so map the live
// invoice back through the local booking that created it.
async function steadfastPendingOrderIds(
  storeId: number | null,
): Promise<number[]> {
  try {
    const invoices = await listPendingParcelInvoices();
    if (invoices.length === 0) return [];

    const candidates = Array.from(
      new Set(
        invoices.flatMap((invoice) => [
          invoice,
          invoice,
        ]),
      ),
    );
    const claims = await prisma.courierBooking.findMany({
      where: {
        invoice: { in: candidates },
        orderId: { not: null },
        ...(storeId ? { storeId } : {}),
      },
      select: { orderId: true },
    });

    return Array.from(
      new Set(
        claims
          .map((claim) => claim.orderId)
          .filter((id): id is number => id !== null),
      ),
    );
  } catch {
    // SteadFast unavailable: the chip shows an empty list, not stale orders.
    return [];
  }
}

export async function getOrdersPageData(
  filters: OrderListFilters,
): Promise<OrderListPageData> {
  const { currencySymbol } = getCurrencyDisplay();
  const timeZone = getStoreTimeZone();
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveOrderRange(filters.range, todayKey);
  const warnings: string[] = [];

  const isBooked = filters.status === "booked";
  const isResend = filters.status === "resend";
  const isReturn = filters.status === "return";
  const isSteadfastPending = filters.status === "steadfast_pending";
  const specialStatus =
    isBooked || isResend || isReturn || isSteadfastPending;

  const chipStoreId = await getCurrentStoreId();
  let includeIds: number[] = [];
  if (isBooked || isResend) {
    // Booked: any order with a consignment. Resend: a "-R-" booking or a
    // resend timeline event.
    const [bookings, timeline] = await Promise.all([
      prisma.courierBooking
        .findMany({
          where: {
            orderId: { not: null },
            ...(chipStoreId ? { storeId: chipStoreId } : {}),
            ...(isBooked
              ? { consignmentId: { not: null } }
              : { invoice: { contains: "-R-" } }),
          },
          select: { orderId: true },
          orderBy: { id: "desc" },
          take: 1000,
        })
        .catch(() => [] as { orderId: number | null }[]),
      prisma.orderTimeline
        .findMany({
          where: {
            type: isBooked ? "booking" : "resend",
            ...(chipStoreId ? { storeId: chipStoreId } : {}),
          },
          select: { orderId: true },
          orderBy: { createdAt: "desc" },
          take: 500,
        })
        .catch(() => [] as { orderId: number }[]),
    ]);
    const ids = [
      ...bookings
        .map((row) => row.orderId)
        .filter((id): id is number => id !== null),
      ...timeline.map((row) => row.orderId),
    ];
    includeIds = Array.from(new Set(ids)).slice(0, 200);
  } else if (isReturn) {
    // Return: live SteadFast return requests + timeline + scanned-in logs.
    const [timeline, received, requestIds] = await Promise.all([
      prisma.orderTimeline
        .findMany({
          where: {
            type: "return",
            ...(chipStoreId ? { storeId: chipStoreId } : {}),
          },
          select: { orderId: true },
          orderBy: { createdAt: "desc" },
          take: 500,
        })
        .catch(() => [] as { orderId: number }[]),
      prisma.receivedLog
        .findMany({
          where: {
            orderId: { not: null },
            ...(chipStoreId ? { storeId: chipStoreId } : {}),
          },
          select: { orderId: true },
          orderBy: { id: "desc" },
          take: 500,
        })
        .catch(() => [] as { orderId: number | null }[]),
      steadfastReturnOrderIds(),
    ]);
    const ids = [
      ...timeline.map((row) => row.orderId),
      ...received
        .map((row) => row.orderId)
        .filter((id): id is number => id !== null),
      ...requestIds,
    ];
    includeIds = Array.from(new Set(ids)).slice(0, 200);
  } else if (isSteadfastPending) {
    // Live SteadFast pending parcels, mapped back to their Woo order ids.
    includeIds = (await steadfastPendingOrderIds(chipStoreId)).slice(0, 200);
  }

  const ordersPromise = specialStatus
    ? includeIds.length === 0
      ? Promise.resolve({
          orders: [] as WooOrder[],
          hasMore: false,
          total: 0,
          totalPages: 0,
        })
      : getOrdersPage({
          page: filters.page,
          perPage: PER_PAGE,
          include: includeIds,
          orderby: SORT_OPTIONS[filters.sort].orderby,
          order: SORT_OPTIONS[filters.sort].order,
        })
    : getOrdersPage({
        page: filters.page,
        perPage: PER_PAGE,
        status: filters.status,
        search: filters.search,
        after: `${range.startDate}T00:00:00`,
        before: `${range.endDate}T23:59:59`,
        orderby: SORT_OPTIONS[filters.sort].orderby,
        order: SORT_OPTIONS[filters.sort].order,
      });

  const [reportResult, statusResult, ordersResult] = await Promise.allSettled([
    getSalesReport(range.startDate, range.endDate),
    getOrderStatusTotals(),
    ordersPromise,
  ]);

  if (reportResult.status === "rejected") {
    warnings.push(`Woo sales report: ${errorMessage(reportResult.reason)}`);
  }
  if (statusResult.status === "rejected") {
    warnings.push(`Woo order totals: ${errorMessage(statusResult.reason)}`);
  }
  if (ordersResult.status === "rejected") {
    warnings.push(`Woo orders: ${errorMessage(ordersResult.reason)}`);
  }

  const report =
    reportResult.status === "fulfilled" ? reportResult.value : null;
  if (report?.excludedOrders?.length) {
    warnings.push(formatAnomalousOrdersWarning(report.excludedOrders));
  }
  const statusTotals: OrderStatusTotal[] =
    statusResult.status === "fulfilled" ? statusResult.value : [];
  const orders =
    ordersResult.status === "fulfilled" ? ordersResult.value.orders : [];
  const hasMore =
    ordersResult.status === "fulfilled" ? ordersResult.value.hasMore : false;
  const totalResults =
    ordersResult.status === "fulfilled" ? ordersResult.value.total : 0;
  const totalPages =
    ordersResult.status === "fulfilled" ? ordersResult.value.totalPages : 0;

  const totalOrders = report?.totalOrders ?? 0;
  const totalRevenue = report?.totalSales ?? 0;

  const stats: OrderStats = {
    totalOrders,
    totalRevenue,
    averageOrderValue: totalOrders > 0 ? totalRevenue / totalOrders : 0,
    statusTotals,
    rangeLabel: range.label,
    startDate: range.startDate,
    endDate: range.endDate,
    updatedAt: formatUpdatedAt(new Date().toISOString(), timeZone),
  };

  const orderItems = orders.map((order) => mapOrderListItem(order, timeZone));
  const orderIds = orderItems.map((item) => item.id);
  const assignments = orderIds.length
    ? await prisma.orderAssignment
        .findMany({
          where: { orderId: { in: orderIds } },
          orderBy: { createdAt: "desc" },
          select: { orderId: true, assigneeName: true, assigneeId: true },
        })
        .catch(() => [])
    : [];
  const assigneeByOrder = new Map<number, string>();
  for (const assignment of assignments) {
    if (!assigneeByOrder.has(assignment.orderId)) {
      assigneeByOrder.set(
        assignment.orderId,
        assignment.assigneeName || assignment.assigneeId,
      );
    }
  }

  const bookings = orderIds.length
    ? await prisma.courierBooking
        .findMany({
          where: {
            orderId: { in: orderIds },
            ...(chipStoreId ? { storeId: chipStoreId } : {}),
          },
          orderBy: { updatedAt: "desc" },
          select: { orderId: true, consignmentId: true, trackingCode: true, invoice: true },
        })
        .catch(() => [])
    : [];
  const bookingByOrder = new Map<
    number,
    {
      consignmentId: string | null;
      trackingCode: string | null;
      invoice: string | null;
    }
  >();
  for (const booking of bookings) {
    if (booking.orderId && !bookingByOrder.has(booking.orderId)) {
      bookingByOrder.set(booking.orderId, {
        consignmentId: booking.consignmentId,
        trackingCode: booking.trackingCode,
        invoice: booking.invoice,
      });
    }
  }

  const duplicateCounts = await findRecentDuplicateCounts(orders).catch(
    () => new Map<number, number>(),
  );

  return {
    orders: orderItems.map((item) => {
      const booking = bookingByOrder.get(item.id);
      const dupCount = duplicateCounts.get(item.id);
      return {
        ...item,
        assigneeName: assigneeByOrder.get(item.id) ?? "",
        courierConsignmentId: booking?.consignmentId ?? null,
        courierTrackingCode: booking?.trackingCode ?? null,
        courierInvoice: booking?.invoice ?? null,
        ...(dupCount ? { isDuplicate: true, duplicateCount: dupCount } : {}),
      };
    }),
    page: filters.page,
    perPage: PER_PAGE,
    hasMore,
    totalPages,
    totalResults,
    stats,
    currencySymbol,
    filters,
    warnings,
  };
}

export async function getOrderDetail(id: number): Promise<OrderDetail> {
  const { currencySymbol } = getCurrencyDisplay();
  const timeZone = getStoreTimeZone();
  const [order, notes] = await Promise.all([
    getOrderById(id),
    getOrderNotes(id).catch(() => [] as WooOrderNote[]),
  ]);

  return mapOrderDetail(order, notes, currencySymbol, timeZone);
}

function billingPayload(input: OrderUpdateInput): Record<string, string> {
  const billing: Record<string, string> = {};
  const set = (key: string, value: string | undefined) => {
    if (value !== undefined) billing[key] = value;
  };

  if (input.name !== undefined) {
    const parts = input.name.trim().split(/\s+/).filter(Boolean);
    set("first_name", parts[0] ?? "");
    set("last_name", parts.slice(1).join(" "));
  } else {
    set("first_name", input.firstName);
    set("last_name", input.lastName);
  }

  set("email", input.email);
  set("phone", input.phone);
  set("company", input.company);
  set("address_1", input.address);
  set("address_2", input.address2);
  set("city", input.city);
  set("state", input.state);
  set("postcode", input.postcode);
  set("country", input.country);

  return billing;
}

export async function updateOrder(
  id: number,
  input: OrderUpdateInput,
  actor?: { id?: string; name?: string },
) {
  if (input.status === "refunded") {
    throw createAppError(
      "Use the refund action to refund an order. Manual status changes to refunded are not allowed.",
      422,
    );
  }

  const payload: Record<string, unknown> = {};
  if (input.status) payload.status = input.status;

  const billing = billingPayload(input);
  if (Object.keys(billing).length > 0) {
    payload.billing = billing;
    payload.shipping = billing;
  }
  if (input.customerNote !== undefined) payload.customer_note = input.customerNote;

  const metaData: Array<{ key: string; value: string }> = [];
  if (input.productName !== undefined) {
    const trimmedProduct = input.productName.trim();
    metaData.push({ key: "_erp_product_name", value: trimmedProduct });
    if (trimmedProduct) {
      const currentOrder = await getOrderById(id);
      const firstItemId = currentOrder.line_items?.[0]?.id;
      if (firstItemId) {
        payload.line_items = [{ id: firstItemId, name: trimmedProduct }];
      }
    }
  }
  if (input.codAmount !== undefined) {
    metaData.push({ key: "_erp_cod_amount", value: String(input.codAmount) });
  }
  if (input.invoice !== undefined) {
    metaData.push({ key: "_erp_invoice", value: input.invoice.trim() });
  }
  if (metaData.length > 0) {
    payload.meta_data = metaData;
  }

  const updatedOrder = await wooWrite<WooOrder>(`/orders/${id}`, "PUT", payload);

  const storeId = (await getCurrentStoreId()) ?? 0;
  if (input.status) {
    try {
      await syncOrderStock(updatedOrder, {
        storeId,
        actorName: actor?.name ?? "System",
        note: `Order update #${updatedOrder.number ?? id} → ${updatedOrder.status}`,
      });
    } catch (error) {
      await prisma.activityLog
        .create({
          data: {
            storeId: storeId || null,
            actor: actor?.name ?? "System",
            action: "stock_sync_failed",
            entity: "order",
            entityId: String(id),
            meta: {
              status: updatedOrder.status,
              error:
                error instanceof Error ? error.message : "Stock sync failed.",
            },
          },
        })
        .catch(() => undefined);
    }
  }
  if (input.customerNote !== undefined || (input.invoice !== undefined && input.invoice.trim())) {
    const bookingUpdate: { note?: string | null; invoice?: string } = {};
    if (input.customerNote !== undefined) {
      bookingUpdate.note = input.customerNote.trim() || null;
    }
    if (input.invoice !== undefined && input.invoice.trim()) {
      bookingUpdate.invoice = input.invoice.trim();
    }
    await prisma.courierBooking.updateMany({
      where: { storeId, orderId: id },
      data: bookingUpdate,
    });
  }

  if (input.status) {
    await recordOrderTimeline({
      orderId: id,
      type: "status",
      actor: actor?.name,
      message: `Status changed to ${input.status}.`,
    });
  }
  if (
    Object.keys(billing).length > 0 ||
    input.customerNote !== undefined ||
    metaData.length > 0
  ) {
    await recordOrderTimeline({
      orderId: id,
      type: "edit",
      actor: actor?.name,
      message: "Order details edited.",
    });
  }

  let steadfastBooking:
    | { booked: boolean; consignmentId?: string; reason?: string }
    | undefined;

  if (input.status === "processing") {
    try {
      steadfastBooking = await bookSteadfastForOrder(id, actor?.name);
    } catch (bookingError) {
      steadfastBooking = {
        booked: false,
        reason:
          bookingError instanceof Error
            ? bookingError.message
            : "SteadFast booking failed.",
      };
    }
  }

  return {
    ...(await getOrderDetail(id)),
    steadfastBooking,
  };
}

export async function bulkUpdateOrders(
  input: OrderBulkUpdateInput,
): Promise<OrderBulkResult> {
  if (input.status === "refunded") {
    throw createAppError(
      "Use the refund action to refund an order. Manual status changes to refunded are not allowed.",
      422,
    );
  }

  const ids = Array.from(new Set(input.ids));
  const result: OrderBulkResult = {
    updated: [],
    failed: [],
    booked: [],
    bookingErrors: [],
  };

  await Promise.all(
    ids.map(async (id) => {
      try {
        const updatedOrder = await wooWrite<WooOrder>(`/orders/${id}`, "PUT", {
          status: input.status,
        });
        result.updated.push(id);
        await recordOrderTimeline({
          orderId: id,
          type: "status",
          actor: "System",
          message: `Bulk status changed to ${input.status}.`,
        });
        const storeId = (await getCurrentStoreId()) ?? 0;
        await syncOrderStock(updatedOrder, {
          storeId,
          actorName: "System",
          note: `Bulk order update #${updatedOrder.number ?? id} → ${updatedOrder.status}`,
        }).catch((error) => {
          return prisma.activityLog
            .create({
              data: {
                storeId: storeId || null,
                actor: "System",
                action: "stock_sync_failed",
                entity: "order",
                entityId: String(id),
                meta: {
                  status: updatedOrder.status,
                  error:
                    error instanceof Error
                      ? error.message
                      : "Stock sync failed.",
                },
              },
            })
            .catch(() => undefined);
        });

        if (input.status === "processing") {
          try {
            const booking = await bookSteadfastForOrder(id);
            if (booking.booked) {
              result.booked.push(id);
            }
          } catch (error) {
            result.bookingErrors.push({
              id,
              error:
                error instanceof Error
                  ? error.message
                  : "SteadFast booking failed.",
            });
          }
        }
      } catch (error) {
        result.failed.push({
          id,
          error:
            error instanceof Error
              ? error.message
              : "Order could not be updated.",
        });
      }
    }),
  );

  return result;
}



export async function createOrderNote(id: number, input: OrderNoteInput) {
  const note = await wooWrite<WooOrderNote>(`/orders/${id}/notes`, "POST", {
    note: input.note,
    customer_note: input.customerNote ?? false,
  });
  if (input.customerNote) {
    await wooWrite(`/orders/${id}`, "PUT", { customer_note: input.note }).catch(() => {});
    const storeId = (await getCurrentStoreId()) ?? 0;
    await prisma.courierBooking.updateMany({
      where: { storeId, orderId: id },
      data: { note: input.note.trim() || null },
    });
  }
  await recordOrderActivity(id, {
    action: "note_added",
    detail: input.note,
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: input.actorRole,
  });
  await recordOrderTimeline({
    orderId: id,
    type: "note",
    actor: input.actorName,
    message: input.note,
  });
  return note;
}

export async function reconcileWooOrders() {
  let checked = 0;
  let booked = 0;
  let failed = 0;

  const { orders } = await getOrdersPage({
    page: 1,
    perPage: 50,
    status: "processing",
  });

  for (const order of orders) {
    checked += 1;
    try {
      const result = await bookSteadfastForOrder(order.id);
      if (result.booked) booked += 1;
    } catch {
      failed += 1;
    }
  }

  await prisma.activityLog.create({
    data: {
      actor: "System",
      action: "woo_reconcile",
      entity: "order",
      meta: { checked, booked, failed },
    },
  });

  return { checked, booked, failed };
}

export async function listOrderAssignments(orderId: number) {
  const storeId = await getCurrentStoreId();
  return prisma.orderAssignment.findMany({
    where: { orderId, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
  });
}

async function enrichAssignments(
  rows: Array<{ orderId: number } & Record<string, unknown>>,
) {
  const results: Array<Record<string, unknown>> = [];

  for (const row of rows) {
    let orderNumber = String(row.orderId);
    let customerNameValue = "";
    let orderStatus = "";
    try {
      const order = await getOrderById(row.orderId);
      orderNumber = order.number ?? String(order.id);
      customerNameValue = customerName(order);
      orderStatus = order.status;
    } catch {
      // Assignment may belong to a different store; keep the order id only.
    }
    results.push({
      ...row,
      orderNumber,
      customerName: customerNameValue,
      orderStatus,
    });
  }

  return results;
}

export async function listMyAssignments(userId: string) {
  const storeId = await getCurrentStoreId();
  const rows = await prisma.orderAssignment.findMany({
    where: { assigneeId: userId, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return enrichAssignments(rows);
}

export async function listAllAssignments() {
  const storeId = await getCurrentStoreId();
  const rows = await prisma.orderAssignment.findMany({
    where: { ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  return enrichAssignments(rows);
}

export interface AssignmentsPageData {
  rows: Array<Record<string, unknown>>;
  page: number;
  perPage: number;
  totalPages: number;
  totalResults: number;
  stats: { total: number; done: number; pending: number };
  filters: {
    q: string;
    status: string;
    sort: string;
    range: DashboardRangeKey;
  };
}

export async function getAssignmentsPage(input: {
  userId: string;
  role: string;
  q?: string;
  status?: string;
  sort?: string;
  range?: DashboardRangeKey;
  page?: number;
  perPage?: number;
}): Promise<AssignmentsPageData> {
  const perPage = Math.min(Math.max(input.perPage ?? 10, 1), 50);
  const page = Math.max(input.page ?? 1, 1);
  const rangeKey: DashboardRangeKey = input.range ?? "all";
  const todayKey = dateKeyInTimeZone(getStoreTimeZone());
  const range = resolveOrderRange(rangeKey, todayKey);
  const start = new Date(`${range.startDate}T00:00:00.000Z`);

  const storeId = await getCurrentStoreId();
  const where: Record<string, unknown> = {
    createdAt: { gte: start },
    ...(storeId ? { storeId } : {}),
  };
  if (input.role !== "admin") where.assigneeId = input.userId;

  const baseRows = await prisma.orderAssignment.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const done = baseRows.filter((row) => row.status === "done").length;
  const stats = {
    total: baseRows.length,
    done,
    pending: baseRows.length - done,
  };

  let rows = (await enrichAssignments(baseRows)) as Array<
    Record<string, unknown>
  >;

  const status = (input.status ?? "any").trim() || "any";
  if (status !== "any") {
    rows = rows.filter((row) => row.status === status);
  }

  const q = (input.q ?? "").trim().toLowerCase();
  if (q) {
    rows = rows.filter((row) =>
      [
        String(row.orderNumber ?? ""),
        String(row.customerName ?? ""),
        String(row.note ?? ""),
        String(row.assigneeName ?? ""),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }

  const sort = input.sort ?? "created-desc";
  rows.sort((a, b) => {
    if (sort === "created-asc") {
      return (
        new Date(String(a.createdAt)).getTime() -
        new Date(String(b.createdAt)).getTime()
      );
    }
    if (sort === "status") {
      return String(a.status).localeCompare(String(b.status));
    }
    return (
      new Date(String(b.createdAt)).getTime() -
      new Date(String(a.createdAt)).getTime()
    );
  });

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const paged = rows.slice((page - 1) * perPage, page * perPage);

  return {
    rows: paged,
    page,
    perPage,
    totalPages,
    totalResults: total,
    stats,
    filters: {
      q: input.q ?? "",
      status,
      sort,
      range: rangeKey,
    },
  };
}

export async function createOrderAssignment(
  orderId: number,
  input: {
    assigneeId: string;
    assigneeName?: string;
    note?: string;
    actorId?: string;
    actorName?: string;
    actorRole?: string;
  },
) {
  const assigneeId = String(input.assigneeId ?? "").trim();
  if (!assigneeId) {
    throw createAppError("Assignee is required.", 422);
  }

  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before assigning an order.", 403);
  }
  await assertAssigneeStoreAccess(assigneeId, storeId);

  const assignment = await prisma.$transaction(async (tx) => {
    // One assignee per order within this store: assigning again replaces the previous one.
    await tx.orderAssignment.deleteMany({ where: { orderId, storeId } });
    return tx.orderAssignment.create({
      data: {
        orderId,
        storeId,
        assigneeId,
        assigneeName: input.assigneeName?.trim() || null,
        note: input.note?.trim() || null,
        createdBy: input.actorName?.trim() || null,
        status: "pending",
      },
    });
  });

  await recordOrderActivity(orderId, {
    action: "assignment_added",
    detail: `Assigned to ${assignment.assigneeName || assignment.assigneeId}.`,
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: input.actorRole,
  });
  await recordOrderTimeline({
    orderId,
    type: "assign",
    actor: input.actorName,
    message: `Assigned to ${assignment.assigneeName || assignment.assigneeId}.`,
  });
  await notifyEvent({
    storeId: await getCurrentStoreId(),
    type: "assignment",
    title: `Order #${orderId} assigned to you`,
    message: input.note?.trim() || "You have a new order assignment.",
    link: `/orders/${orderId}`,
    eventKey: `assign:${assignment.id}`,
    userIds: [assignment.assigneeId],
  });

  return assignment;
}

export interface BulkAssignResult {
  id: number;
  ok: boolean;
  reason?: string;
}

export async function bulkAssignOrders(
  orderIds: number[],
  input: {
    assigneeId: string;
    assigneeName?: string;
    note?: string;
    actorId?: string;
    actorName?: string;
    actorRole?: string;
  },
): Promise<BulkAssignResult[]> {
  const results: BulkAssignResult[] = [];
  const unique = Array.from(
    new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0)),
  );

  for (const id of unique) {
    try {
      await createOrderAssignment(id, input);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({
        id,
        ok: false,
        reason: error instanceof Error ? error.message : "Assignment failed.",
      });
    }
  }

  return results;
}

export async function updateOrderAssignment(
  orderId: number,
  assignmentId: number,
  input: { status: string; actorId?: string; actorName?: string; actorRole?: string },
) {
  const status = String(input.status ?? "").trim();
  if (
    !["pending", "done", "assigned", "in_progress", "completed", "cancelled"].includes(
      status,
    )
  ) {
    throw createAppError("Invalid assignment status.", 422);
  }

  const storeId = await getCurrentStoreId();
  const existing = await prisma.orderAssignment.findFirst({
    where: { id: assignmentId, orderId, ...(storeId ? { storeId } : {}) },
    select: { status: true, doneAt: true },
  });
  if (!existing) {
    throw createAppError("Assignment not found in this store.", 404);
  }

  const assignment = await prisma.orderAssignment.update({
    where: { id: assignmentId },
    data: {
      status,
      doneAt:
        status === "done" ? (existing.doneAt ?? new Date()) : null,
    },
  });

  await recordOrderActivity(orderId, {
    action: "assignment_updated",
    detail: `Assignment marked ${status}.`,
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: input.actorRole,
  });
  await recordOrderTimeline({
    orderId,
    type: "assign",
    actor: input.actorName,
    message: `Assignment marked ${status}.`,
  });

  return assignment;
}

export async function deleteOrderAssignment(
  orderId: number,
  assignmentId: number,
  actor?: { actorId?: string; actorName?: string; actorRole?: string },
) {
  const storeId = await getCurrentStoreId();
  const existing = await prisma.orderAssignment.findFirst({
    where: { id: assignmentId, orderId, ...(storeId ? { storeId } : {}) },
    select: { id: true, assigneeName: true, assigneeId: true },
  });
  if (!existing) {
    throw createAppError("Assignment not found in this store.", 404);
  }
  const assignment = await prisma.orderAssignment.delete({
    where: { id: existing.id },
  });
  await recordOrderActivity(orderId, {
    action: "assignment_removed",
    detail: `Assignment for ${assignment.assigneeName || assignment.assigneeId} removed.`,
    actorId: actor?.actorId,
    actorName: actor?.actorName,
    actorRole: actor?.actorRole,
  });
  return { deleted: true, id: assignmentId };
}

export async function listOrderActivity(orderId: number) {
  const storeId = await getCurrentStoreId();
  return prisma.orderActivity.findMany({
    where: { orderId, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
}

export async function getOrderTimeline(orderId: number) {
  return listOrderTimeline(orderId);
}

async function recordOrderActivity(
  orderId: number,
  input: {
    action: string;
    detail?: string;
    actorId?: string;
    actorName?: string;
    actorRole?: string;
  },
) {
  return prisma.orderActivity.create({
    data: {
      storeId: await getCurrentStoreId(),
      orderId,
      action: input.action,
      detail: input.detail?.trim() || null,
      actorId: input.actorId?.trim() || null,
      actorName: input.actorName?.trim() || null,
    },
  });
}

