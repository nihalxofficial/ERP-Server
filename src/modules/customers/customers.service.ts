import { getCurrencyDisplay } from "../../config/env";
import { resolveSteadfastConfig } from "../stores/stores.service";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import { serverFetch } from "../../utils/http";
import {
  anomalousWooOrderInfo,
  formatAnomalousOrdersWarning,
  getOrdersPage,
  isAnomalousWooOrder,
} from "../../utils/woocommerce";
import {
  assertAssigneeStoreAccess,
  getCurrentStoreId,
} from "../stores/stores.service";
import type {
  CustomerDetail,
  CustomerListFilters,
  CustomerListItem,
  CustomerOrderSummary,
  CustomerStats,
  CustomersPageData,
  WooOrder,
} from "../../types";

const PER_PAGE = 20;
const SCAN_PAGES = 5;
const SCAN_PER_PAGE = 100;

function normalizePhone(phone?: string): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.startsWith("880") && digits.length >= 13) {
    return `0${digits.slice(3)}`;
  }
  return digits;
}

function customerKey(order: WooOrder): string {
  const phone = normalizePhone(order.billing?.phone);
  if (phone) return phone;

  const email = (order.billing?.email ?? "").trim().toLowerCase();
  if (email) return email;

  return `order-${order.id}`;
}

function fullName(order: WooOrder): string {
  const name = [order.billing?.first_name, order.billing?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || "Guest Customer";
}

function formatAddress(order: WooOrder): string {
  return [
    order.billing?.address_1,
    order.billing?.address_2,
    order.billing?.city,
    order.billing?.state,
  ]
    .filter(Boolean)
    .join(", ");
}

function mapOrderSummary(order: WooOrder): CustomerOrderSummary {
  const itemsCount = (order.line_items ?? []).reduce(
    (sum, item) => sum + (Number(item.quantity) || 0),
    0,
  );

  return {
    id: order.id,
    number: order.number || String(order.id),
    status: order.status,
    dateCreated: order.date_created,
    total: Number(order.total) || 0,
    itemsCount,
    paymentMethod: order.payment_method_title || order.payment_method || "—",
  };
}

async function loadAllRecentOrders(): Promise<{
  orders: WooOrder[];
  truncated: boolean;
  excludedOrders: NonNullable<
    ReturnType<typeof anomalousWooOrderInfo>
  >[];
}> {
  const orders: WooOrder[] = [];
  const excludedOrders: NonNullable<
    ReturnType<typeof anomalousWooOrderInfo>
  >[] = [];
  let truncated = false;

  for (let page = 1; page <= SCAN_PAGES; page += 1) {
    const result = await getOrdersPage({
      page,
      perPage: SCAN_PER_PAGE,
      status: "any",
    });

    for (const order of result.orders) {
      const anomaly = anomalousWooOrderInfo(order);
      if (anomaly) {
        excludedOrders.push(anomaly);
      } else if (!isAnomalousWooOrder(order)) {
        orders.push(order);
      }
    }

    if (result.orders.length < SCAN_PER_PAGE) {
      break;
    }

    if (page === SCAN_PAGES && result.total > SCAN_PAGES * SCAN_PER_PAGE) {
      truncated = true;
    }
  }

  return { orders, truncated, excludedOrders };
}

function buildCustomers(orders: WooOrder[]): Array<{
  customer: CustomerListItem;
  orders: CustomerOrderSummary[];
}> {
  const groups = new Map<
    string,
    { customer: CustomerListItem; orders: CustomerOrderSummary[] }
  >();

  for (const order of orders) {
    const key = customerKey(order);
    const summary = mapOrderSummary(order);
    const isCancelled = order.status === "cancelled";
    const orderTotal = Number(order.total) || 0;
    const existing = groups.get(key);

    if (!existing) {
      groups.set(key, {
        customer: {
          id: key,
          name: fullName(order),
          phone: (order.billing?.phone ?? "").trim(),
          email: (order.billing?.email ?? "").trim(),
          city: (order.billing?.city ?? "").trim(),
          address: formatAddress(order),
          ordersCount: 1,
          cancelledCount: isCancelled ? 1 : 0,
          totalSpent: isCancelled ? 0 : orderTotal,
          lastOrderDate: order.date_created,
          lastOrderId: order.id,
        },
        orders: [summary],
      });
      continue;
    }

    existing.orders.push(summary);
    existing.customer.ordersCount += 1;
    if (isCancelled) {
      existing.customer.cancelledCount += 1;
    } else {
      existing.customer.totalSpent += orderTotal;
    }
    if (order.date_created > existing.customer.lastOrderDate) {
      existing.customer.lastOrderDate = order.date_created;
      existing.customer.lastOrderId = order.id;
      if (fullName(order) !== "Guest Customer") {
        existing.customer.name = fullName(order);
      }
      if (!existing.customer.phone && order.billing?.phone) {
        existing.customer.phone = order.billing.phone.trim();
      }
      if (!existing.customer.email && order.billing?.email) {
        existing.customer.email = order.billing.email.trim();
      }
      if (!existing.customer.address && formatAddress(order)) {
        existing.customer.address = formatAddress(order);
      }
    }
  }

  return Array.from(groups.values());
}

export async function getCustomersPageData(
  filters: CustomerListFilters,
): Promise<CustomersPageData> {
  const { currencySymbol } = getCurrencyDisplay();
  const { orders, truncated, excludedOrders } = await loadAllRecentOrders();
  const grouped = buildCustomers(orders).map((entry) => entry.customer);
  const warnings: string[] = [];

  if (truncated) {
    warnings.push(
      `Customers are built from the latest ${SCAN_PAGES * SCAN_PER_PAGE} WooCommerce orders.`,
    );
  }
  if (excludedOrders.length > 0) {
    warnings.push(formatAnomalousOrdersWarning(excludedOrders));
  }

  const stats: CustomerStats = {
    totalCustomers: grouped.length,
    repeatCustomers: grouped.filter((item) => item.ordersCount > 1).length,
    totalOrders: orders.length,
    customersWithCancellations: grouped.filter(
      (item) => item.cancelledCount > 0,
    ).length,
  };

  const q = (filters.q ?? "").toLowerCase();
  const filtered = grouped.filter((item) => {
    if (filters.filter === "repeat" && item.ordersCount <= 1) return false;
    if (filters.filter === "cancelled" && item.cancelledCount <= 0) {
      return false;
    }
    if (filters.filter === "single" && item.ordersCount !== 1) return false;

    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.phone.toLowerCase().includes(q) ||
      item.email.toLowerCase().includes(q) ||
      item.city.toLowerCase().includes(q)
    );
  });

  filtered.sort((a, b) => {
    if (filters.sort === "orders-desc") return b.ordersCount - a.ordersCount;
    if (filters.sort === "spent-desc") return b.totalSpent - a.totalSpent;
    if (filters.sort === "cancelled-desc") {
      return b.cancelledCount - a.cancelledCount;
    }
    return (
      new Date(b.lastOrderDate).getTime() - new Date(a.lastOrderDate).getTime()
    );
  });

  const totalResults = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const page = Math.min(filters.page, totalPages);
  const start = (page - 1) * PER_PAGE;

  const storeId = await getCurrentStoreId();
  const pageCustomers = filtered.slice(start, start + PER_PAGE);
  const customerKeys = pageCustomers.map((customer) => customer.id);
  const assignments = customerKeys.length
    ? await prisma.customerAssignment
        .findMany({
          where: {
            customerKey: { in: customerKeys },
            ...(storeId ? { storeId } : {}),
          },
          orderBy: { createdAt: "desc" },
          select: {
            customerKey: true,
            assigneeName: true,
            assigneeId: true,
          },
        })
        .catch(() => [])
    : [];
  const assigneeByKey = new Map<string, string>();
  for (const assignment of assignments) {
    if (!assigneeByKey.has(assignment.customerKey)) {
      assigneeByKey.set(
        assignment.customerKey,
        assignment.assigneeName || assignment.assigneeId,
      );
    }
  }

  return {
    customers: pageCustomers.map((customer) => ({
      ...customer,
      assigneeName: assigneeByKey.get(customer.id) ?? "",
    })),
    filters: { ...filters, page },
    page,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
    stats,
    currencySymbol,
    warnings,
  };
}

async function fetchSteadfastFraudScore(phone: string) {
  const digits = normalizePhone(phone);
  if (digits.length < 10) return null;

  try {
    const config = await resolveSteadfastConfig();
    const data = await serverFetch<{
      delivery_ratio?: number | null;
      cancellation_ratio?: number | null;
      total_reports?: number;
      volume_band?: string;
    }>(`${config.baseUrl}/fraud_check/score/${encodeURIComponent(digits)}`, {
      headers: {
        "Api-Key": config.apiKey,
        "Secret-Key": config.secretKey,
        Accept: "application/json",
      },
    });

    return {
      deliveryRatio:
        typeof data.delivery_ratio === "number" ? data.delivery_ratio : null,
      cancellationRatio:
        typeof data.cancellation_ratio === "number"
          ? data.cancellation_ratio
          : null,
      totalReports: Number(data.total_reports) || 0,
      volumeBand: data.volume_band,
    };
  } catch {
    return null;
  }
}

export async function getCustomerDetail(
  rawId: string,
): Promise<CustomerDetail> {
  const id = decodeURIComponent(rawId);
  const { currencySymbol } = getCurrencyDisplay();
  const { orders } = await loadAllRecentOrders();
  const match = buildCustomers(orders).find(
    (entry) => entry.customer.id === id,
  );

  if (!match) {
    throw createAppError("Customer not found.", 404);
  }

  const sortedOrders = [...match.orders].sort(
    (a, b) =>
      new Date(b.dateCreated).getTime() - new Date(a.dateCreated).getTime(),
  );
  const cancelledOrders = sortedOrders.filter(
    (order) => order.status === "cancelled",
  );
  const fraudScore = match.customer.phone
    ? await fetchSteadfastFraudScore(match.customer.phone)
    : null;

  const storeId = await getCurrentStoreId();
  const assignment = await prisma.customerAssignment.findFirst({
    where: { customerKey: id, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
    select: { assigneeId: true, assigneeName: true },
  });

  const orderIdSet = new Set(sortedOrders.map((order) => order.id));
  const rawOrders = orders.filter((order) => orderIdSet.has(order.id));

  const activeCount = Math.max(0, match.customer.ordersCount - cancelledOrders.length);
  const averageOrderValue =
    activeCount > 0 ? match.customer.totalSpent / activeCount : 0;

  const dates = sortedOrders
    .map((order) => order.dateCreated)
    .filter(Boolean)
    .sort();
  const firstOrderDate = dates[0] ?? null;
  const lastOrderDate = dates.length > 0 ? dates[dates.length - 1] : null;
  const daysSinceLastOrder = lastOrderDate
    ? Math.floor((Date.now() - new Date(lastOrderDate).getTime()) / 86_400_000)
    : null;

  const statusCounts = {
    completed: 0,
    processing: 0,
    pending: 0,
    cancelled: 0,
    other: 0,
  };
  const paymentFrequency = new Map<string, number>();
  for (const order of sortedOrders) {
    if (order.status === "completed") statusCounts.completed += 1;
    else if (order.status === "processing") statusCounts.processing += 1;
    else if (order.status === "pending") statusCounts.pending += 1;
    else if (order.status === "cancelled") statusCounts.cancelled += 1;
    else statusCounts.other += 1;

    const method = order.paymentMethod || "—";
    paymentFrequency.set(method, (paymentFrequency.get(method) ?? 0) + 1);
  }
  const preferredPaymentMethod =
    [...paymentFrequency.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";

  const isCodMethod = (method: string) => /cod|cash/i.test(method);
  let codCount = 0;
  for (const order of sortedOrders) {
    if (isCodMethod(order.paymentMethod)) codCount += 1;
  }
  const prepaidCount = sortedOrders.length - codCount;

  let refundedTotal = 0;
  const productMap = new Map<
    string,
    { name: string; quantity: number; revenue: number }
  >();
  for (const order of rawOrders) {
    for (const refund of order.refunds ?? []) {
      refundedTotal += Math.abs(Number(refund?.total) || 0);
    }
    for (const item of order.line_items ?? []) {
      const name = item.name ?? `Product #${item.product_id}`;
      const entry =
        productMap.get(name) ?? { name, quantity: 0, revenue: 0 };
      entry.quantity += Number(item.quantity) || 0;
      entry.revenue += Number(item.total) || 0;
      productMap.set(name, entry);
    }
  }
  const topProducts = [...productMap.values()]
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5);

  return {
    customer: match.customer,
    orders: sortedOrders,
    cancelledOrders,
    fraudScore,
    currencySymbol,
    insights: {
      assignedEmployee: assignment
        ? {
            id: assignment.assigneeId,
            name: assignment.assigneeName || assignment.assigneeId,
          }
        : null,
      averageOrderValue,
      firstOrderDate,
      lastOrderDate,
      daysSinceLastOrder,
      repeat: match.customer.ordersCount > 1,
      refundedTotal,
      codCount,
      prepaidCount,
      statusCounts,
      preferredPaymentMethod,
      topProducts,
    },
  };
}

export async function listCustomerNotes(rawId: string) {
  const customerKey = decodeURIComponent(rawId);
  const storeId = await getCurrentStoreId();
  return prisma.customerNote.findMany({
    where: { customerKey, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
  });
}

export async function createCustomerNote(
  rawId: string,
  input: { note: string; createdBy?: string; createdById?: string; phone?: string },
) {
  const customerKey = decodeURIComponent(rawId);
  const storeId = await getCurrentStoreId();
  const note = String(input.note ?? "").trim();
  if (!note) {
    throw createAppError("Note is required.", 422);
  }

  const created = await prisma.customerNote.create({
    data: {
      storeId,
      customerKey,
      note,
      createdBy: input.createdBy?.trim() || null,
      phone: input.phone?.trim() || null,
    },
  });
  return created;
}

export async function deleteCustomerNote(rawId: string, noteId: number) {
  const customerKey = decodeURIComponent(rawId);
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before deleting a note.", 403);
  }
  const note = await prisma.customerNote.findFirst({
    where: { id: noteId, customerKey, storeId },
  });
  if (!note) {
    throw createAppError("Note not found.", 404);
  }
  await prisma.customerNote.delete({ where: { id: noteId } });
  return { deleted: true, id: noteId };
}

export async function assignCustomer(input: {
  customerKey: string;
  customerName?: string;
  assigneeId: string;
  assigneeName?: string;
  note?: string;
  actorName?: string;
}) {
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before assigning a customer.", 403);
  }
  const customerKey = input.customerKey.trim();
  if (!customerKey) throw createAppError("Customer is required.", 422);
  if (!input.assigneeId?.trim()) {
    throw createAppError("Select an employee to assign.", 422);
  }
  await assertAssigneeStoreAccess(input.assigneeId.trim(), storeId);

  return prisma.$transaction(async (tx) => {
    await tx.customerAssignment.deleteMany({ where: { storeId, customerKey } });
    return tx.customerAssignment.create({
      data: {
        storeId,
        customerKey,
        customerName: input.customerName?.trim() || null,
        assigneeId: input.assigneeId.trim(),
        assigneeName: input.assigneeName?.trim() || null,
        note: input.note?.trim() || null,
        createdBy: input.actorName?.trim() || null,
        status: "pending",
      },
    });
  });
}

export interface BulkCustomerAssignResult {
  customerKey: string;
  ok: boolean;
  reason?: string;
}

export async function bulkAssignCustomers(input: {
  items: Array<{ customerKey: string; customerName?: string }>;
  assigneeId: string;
  assigneeName?: string;
  note?: string;
  actorName?: string;
}): Promise<BulkCustomerAssignResult[]> {
  const results: BulkCustomerAssignResult[] = [];
  const seen = new Set<string>();
  for (const item of input.items) {
    const customerKey = String(item.customerKey ?? "").trim();
    if (!customerKey || seen.has(customerKey)) continue;
    seen.add(customerKey);
    try {
      await assignCustomer({
        customerKey,
        customerName: item.customerName,
        assigneeId: input.assigneeId,
        assigneeName: input.assigneeName,
        note: input.note,
        actorName: input.actorName,
      });
      results.push({ customerKey, ok: true });
    } catch (error) {
      results.push({
        customerKey,
        ok: false,
        reason: error instanceof Error ? error.message : "Assignment failed.",
      });
    }
  }
  return results;
}

export async function updateCustomerAssignmentStatus(input: {
  id: number;
  status: string;
}) {
  const storeId = await getCurrentStoreId();
  if (!storeId) {
    throw createAppError("Select a store before updating an assignment.", 403);
  }
  const row = await prisma.customerAssignment.findFirst({
    where: { id: input.id, storeId },
  });
  if (!row) throw createAppError("Assignment not found.", 404);
  if (["done", "cancelled", "completed"].includes(row.status)) {
    throw createAppError("This assignment is already final.", 409);
  }
  return prisma.customerAssignment.update({
    where: { id: input.id },
    data: {
      status: input.status,
      doneAt: input.status === "done" ? (row.doneAt ?? new Date()) : null,
    },
  });
}

export async function listCustomerAssignments(input: {
  userId?: string;
  all?: boolean;
}) {
  const storeId = await getCurrentStoreId();
  const rows = await prisma.customerAssignment.findMany({
    where: {
      ...(storeId ? { storeId } : {}),
      ...(!input.all && input.userId ? { assigneeId: input.userId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return rows.map((row) => ({
    ...row,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

function dhakaDayStart(offsetDays = 0): Date {
  const now = new Date();
  const dhaka = new Date(now.getTime() + 6 * 3_600_000);
  const base = Date.UTC(
    dhaka.getUTCFullYear(),
    dhaka.getUTCMonth(),
    dhaka.getUTCDate(),
  );
  return new Date(base - 6 * 3_600_000 - offsetDays * 86_400_000);
}

export async function getCustomerAssignmentsPage(input: {
  userId: string;
  role: string;
  q?: string;
  status?: string;
  sort?: string;
  range?: string;
  page?: number;
  perPage?: number;
}) {
  const storeId = await getCurrentStoreId();
  const perPage = Math.min(Math.max(input.perPage ?? 20, 1), 50);
  const page = Math.max(input.page ?? 1, 1);
  const range = input.range ?? "all";

  const where: Record<string, unknown> = {
    ...(storeId ? { storeId } : {}),
    ...(input.role !== "admin" ? { assigneeId: input.userId } : {}),
  };
  if (range === "today") where.createdAt = { gte: dhakaDayStart(0) };
  else if (range === "yesterday") {
    where.createdAt = { gte: dhakaDayStart(1), lt: dhakaDayStart(0) };
  } else if (range === "7days") where.createdAt = { gte: dhakaDayStart(6) };
  else if (range === "30days") where.createdAt = { gte: dhakaDayStart(29) };
  else if (range === "6months") where.createdAt = { gte: dhakaDayStart(182) };
  else if (range === "1year") where.createdAt = { gte: dhakaDayStart(364) };

  const base = await prisma.customerAssignment.findMany({
    where,
    select: { status: true },
  });
  const done = base.filter((row) => row.status === "done").length;
  const stats = { total: base.length, done, pending: base.length - done };

  const orderBy =
    input.sort === "created-asc"
      ? { createdAt: "asc" as const }
      : input.sort === "status"
        ? { status: "asc" as const }
        : { createdAt: "desc" as const };

  let rows = await prisma.customerAssignment.findMany({ where, orderBy });

  const status = (input.status ?? "any").trim() || "any";
  if (status !== "any") rows = rows.filter((row) => row.status === status);

  const q = (input.q ?? "").trim().toLowerCase();
  if (q) {
    rows = rows.filter((row) =>
      [row.customerName ?? "", row.customerKey, row.note ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const paged = rows.slice((page - 1) * perPage, page * perPage);

  return {
    rows: paged.map((row) => ({
      ...row,
      doneAt: row.doneAt ? row.doneAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    page,
    perPage,
    totalPages,
    totalResults: total,
    stats,
    filters: { q: input.q ?? "", status, sort: input.sort ?? "created-desc", range },
  };
}


