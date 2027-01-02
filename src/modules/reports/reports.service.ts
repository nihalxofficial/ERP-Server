import { getCurrentStoreId, resolveIntegrationAvailability } from "../stores/stores.service";
import { getStoreCourierSummary } from "../courier/courier-summary.service";
import { formatAnomalousOrdersWarning, getSalesReport } from "../../utils/woocommerce";
import { prisma } from "../../prisma";
import {
  buildDelivery,
  buildSales,
  getDashboardData,
} from "../dashboard/dashboard.service";
import type {
  DashboardRangeKey,
  DeliveryRatioMetric,
  SalesPeriod,
  SalesPoint,
  TopCustomer,
  TopProduct,
} from "../../types";
import type { ReportRangeKey } from "./reports.validation";

export interface EmployeePerformance {
  userId: string;
  name: string;
  email: string;
  assignmentsTotal: number;
  assignmentsDone: number;
  assignmentsPending: number;
  completionRate: number;
  avgCompletionDays: number | null;
  lastAssignedAt: string | null;
  customerAssignmentsTotal: number;
  customerAssignmentsDone: number;
  customerAssignmentsPending: number;
}

export async function getPerformance(user: {
  id: string;
  role: string;
}): Promise<EmployeePerformance[]> {
  const isAdmin = user.role === "admin";

  const users = await prisma.user.findMany({
    where: isAdmin ? { role: "employee" } : { id: user.id },
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
  });
  const ids = users.map((item) => item.id);
  if (ids.length === 0) return [];

  const storeId = await getCurrentStoreId();
  const [assignments, customerAssignments] = await Promise.all([
    prisma.orderAssignment.findMany({
      where: {
        assigneeId: { in: ids },
        ...(storeId ? { storeId } : {}),
      },
      select: {
        assigneeId: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        doneAt: true,
      },
    }),
    prisma.customerAssignment.findMany({
      where: {
        assigneeId: { in: ids },
        ...(storeId ? { storeId } : {}),
      },
      select: {
        assigneeId: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        doneAt: true,
      },
    }),
  ]);

  return users.map((item) => {
    const userAssignments = assignments.filter(
      (assignment) => assignment.assigneeId === item.id,
    );
    const orderDoneRows = userAssignments.filter(
      (assignment) => assignment.status === "done",
    );
    const orderDone = orderDoneRows.length;
    const orderTotal = userAssignments.length;

    const userCustomers = customerAssignments.filter(
      (assignment) => assignment.assigneeId === item.id,
    );
    const customerDoneRows = userCustomers.filter(
      (assignment) => assignment.status === "done",
    );
    const customerDone = customerDoneRows.length;
    const customerTotal = userCustomers.length;

    const total = orderTotal + customerTotal;
    const done = orderDone + customerDone;

    // Avg completion and last assigned span both order and customer tasks.
    const durations = [
      ...orderDoneRows.map(
        (row) =>
          (row.doneAt ?? row.updatedAt).getTime() - row.createdAt.getTime(),
      ),
      ...customerDoneRows.map(
        (row) =>
          (row.doneAt ?? row.updatedAt).getTime() - row.createdAt.getTime(),
      ),
    ].filter((ms) => ms > 0);
    const avgCompletionDays =
      durations.length > 0
        ? Math.round(
            (durations.reduce((sum, ms) => sum + ms, 0) /
              durations.length /
              86_400_000) *
              10,
          ) / 10
        : null;

    const createdTimes = [
      ...userAssignments.map((row) => row.createdAt.getTime()),
      ...userCustomers.map((row) => row.createdAt.getTime()),
    ];
    const lastAssignedAt =
      createdTimes.length > 0
        ? new Date(Math.max(...createdTimes)).toISOString()
        : null;

    return {
      userId: item.id,
      name: item.name,
      email: item.email,
      assignmentsTotal: orderTotal,
      assignmentsDone: orderDone,
      assignmentsPending: orderTotal - orderDone,
      completionRate: total > 0 ? Math.round((done / total) * 100) : 0,
      avgCompletionDays,
      lastAssignedAt,
      customerAssignmentsTotal: customerTotal,
      customerAssignmentsDone: customerDone,
      customerAssignmentsPending: customerTotal - customerDone,
    };
  });
}

export interface ReportsData {
  storeId?: number | null;
  storeName?: string;
  dateBasis?: "booking_date";
  lastSyncedAt?: string | null;
  rangeKey: ReportRangeKey;
  rangeLabel: string;
  fromDate: string;
  toDate: string;
  generatedAt: string;
  currencySymbol: string;
  totalSales: number;
  totalOrders: number;
  topProducts: TopProduct[];
  topCustomers: TopCustomer[];
  sales: Record<SalesPeriod, SalesPoint[]>;
  salesAvailable: boolean;
  salesNote?: string;
  delivery: DeliveryRatioMetric[];
  deliveryNote: string;
  salesSeries: Array<{ label: string; sales: number; orders: number }>;
  courierStats: {
    total: number;
    delivered: number;
    partial: number;
    cancelled: number;
    pending: number;
    successRate: number;
    cancelRate: number;
    returnRequestsCount: number;
  };
  operationStats: {
    exchangeCount: number;
    rescheduleCount: number;
    receivedCount: number;
    returnChargeTotal: number;
    barcodeReturnRatio: number;
  };
  employeePerformance: Array<{
    name: string;
    assigned: number;
    completed: number;
  }>;
  warnings: string[];
}

const RANGE_LABELS: Record<ReportRangeKey, string> = {
  "7days": "Last 7 days",
  "30days": "Last 30 days",
  "6months": "Last 6 months",
  "1year": "Last 12 months",
  all: "All time",
};

function addDaysToKey(dateKey: string, days: number): string {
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

function resolveReportRange(
  rangeKey: ReportRangeKey,
  timeZone: string,
): { label: string; from: string; to: string } {
  const to = dateKeyInZone(timeZone);
  const from =
    rangeKey === "all"
      ? "2020-01-01"
      : rangeKey === "7days"
        ? addDaysToKey(to, -6)
        : rangeKey === "30days"
          ? addDaysToKey(to, -29)
          : rangeKey === "6months"
            ? firstDayMonthsAgo(to, 5)
            : addDaysToKey(to, -364);
  return { label: RANGE_LABELS[rangeKey], from, to };
}

function dateKeyInZone(timeZone: string, offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export async function getReportsData(
  rangeKey: ReportRangeKey = "30days",
  options: { isAdmin?: boolean } = {},
): Promise<ReportsData> {
  const availability = await resolveIntegrationAvailability();
  const { currencySymbol, timeZone } = availability;
  const range = resolveReportRange(rangeKey, timeZone);
  const from = range.from;
  const to = range.to;
  const warnings: string[] = [];

  const wooOk = availability.wooConfigured;

  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T23:59:59.999Z`);
  const storeId = await getCurrentStoreId();
  const storeRow = storeId
    ? await prisma.store
        .findUnique({ where: { id: storeId }, select: { name: true } })
        .catch(() => null)
    : null;
  const storeName = storeRow?.name || (storeId ? `Store #${storeId}` : "");
  const [
    salesRes,
    sfSummaryRes,
    exchangeRes,
    rescheduleRes,
    receivedRes,
    assignRes,
    taskRes,
  ] = await Promise.allSettled([
    wooOk ? getSalesReport(from, to) : Promise.resolve(null),
    getStoreCourierSummary({
      storeId,
      startDate: from,
      endDate: to,
      timeZone,
    }),
    prisma.reminder.count({
      where: {
        type: "Exchange",
        dueAt: { gte: start, lte: end },
        ...(storeId ? { storeId } : {}),
      },
    }),
    prisma.reminder.count({
      where: {
        type: "Reschedule",
        dueAt: { gte: start, lte: end },
        ...(storeId ? { storeId } : {}),
      },
    }),
    prisma.receivedLog.aggregate({
      where: {
        receivedAt: { gte: start, lte: end },
        ...(storeId ? { storeId } : {}),
      },
      _count: { _all: true },
      _sum: { returnCharge: true },
    }),
    prisma.orderAssignment.groupBy({
      by: ["assigneeName", "status"],
      where: {
        createdAt: { gte: start, lte: end },
        ...(storeId ? { storeId } : {}),
      },
      _count: { _all: true },
    }),
    prisma.employeeTask.groupBy({
      by: ["userId", "status"],
      where: { createdAt: { gte: start, lte: end } },
      _count: { _all: true },
    }),
  ]);

  if (salesRes.status === "rejected") {
    warnings.push("WooCommerce sales report could not be loaded.");
  }
  if (sfSummaryRes.status === "rejected") {
    warnings.push("Store courier stats could not be loaded.");
  }

  const salesReport = salesRes.status === "fulfilled" ? salesRes.value : null;
  if (salesReport?.excludedOrders?.length) {
    warnings.push(formatAnomalousOrdersWarning(salesReport.excludedOrders));
  }
  const salesEntries = Object.entries(salesReport?.totals ?? {}).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  const salesSeries = salesEntries.map(([label, item]) => ({
    label,
    sales: Number(item.sales) || 0,
    orders: Number(item.orders) || 0,
  }));
  const totalSales = salesSeries.reduce((sum, item) => sum + item.sales, 0);
  const totalOrders =
    salesReport?.totalOrders ??
    salesSeries.reduce((sum, item) => sum + item.orders, 0);

  const sfSummary =
    sfSummaryRes.status === "fulfilled" ? sfSummaryRes.value : null;

  const delivered = sfSummary?.delivered ?? 0;
  const partial = sfSummary?.partial ?? 0;
  const cancelled = sfSummary?.cancelled ?? 0;
  const pending = sfSummary?.pending ?? 0;
  const totalSf = sfSummary?.total ?? 0;
  const exchangeCount = exchangeRes.status === "fulfilled" ? exchangeRes.value : 0;
  const rescheduleCount =
    rescheduleRes.status === "fulfilled" ? rescheduleRes.value : 0;
  const received =
    receivedRes.status === "fulfilled"
      ? receivedRes.value
      : { _count: { _all: 0 }, _sum: { returnCharge: 0 } };
  const receivedCount = received._count._all;
  const returnChargeTotal = received._sum.returnCharge ?? 0;
  const receivedWithCharge =
    receivedCount > 0
      ? await prisma.receivedLog.count({
          where: {
            receivedAt: { gte: start, lte: end },
            ...(storeId ? { storeId } : {}),
            returnCharge: { gt: 0 },
          },
        })
      : 0;

  const performance = new Map<
    string,
    { name: string; assigned: number; completed: number }
  >();
  if (assignRes.status === "fulfilled") {
    for (const row of assignRes.value) {
      const name = row.assigneeName || "Unassigned";
      const entry = performance.get(name) ?? {
        name,
        assigned: 0,
        completed: 0,
      };
      entry.assigned += row._count._all;
      if (row.status === "completed") entry.completed += row._count._all;
      performance.set(name, entry);
    }
  }
  const taskUserIds =
    taskRes.status === "fulfilled"
      ? [...new Set(taskRes.value.map((row) => row.userId))]
      : [];
  const taskUsers =
    taskUserIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: taskUserIds } },
          select: { id: true, name: true },
        })
      : [];
  const taskUserMap = new Map(taskUsers.map((user) => [user.id, user.name]));

  if (taskRes.status === "fulfilled") {
    for (const row of taskRes.value) {
      const name = taskUserMap.get(row.userId) || row.userId;
      const entry = performance.get(name) ?? {
        name,
        assigned: 0,
        completed: 0,
      };
      entry.assigned += row._count._all;
      if (row.status === "done") entry.completed += row._count._all;
      performance.set(name, entry);
    }
  }

  const dashboard = await getDashboardData(
    rangeKey as DashboardRangeKey,
    rangeKey as DashboardRangeKey,
    { isAdmin: options.isAdmin },
  ).catch(() => null);
  let sales = dashboard?.sales ?? {
    daily: [],
    weekly: [],
    monthly: [],
  };
  let salesAvailable = dashboard?.salesAvailable ?? false;
  let salesNote = dashboard?.salesNote;
  if (!salesAvailable && salesReport) {
    const [dailySalesRes, monthlySalesRes] = await Promise.allSettled([
      getSalesReport(addDaysToKey(to, -89), to),
      getSalesReport(firstDayMonthsAgo(to, 5), to),
    ]);
    const fallbackSales = buildSales(
      dailySalesRes.status === "fulfilled" ? dailySalesRes.value : null,
      monthlySalesRes.status === "fulfilled"
        ? monthlySalesRes.value
        : salesReport,
      to,
    );
    sales = fallbackSales.sales;
    salesAvailable = fallbackSales.available;
    salesNote = fallbackSales.note;
  }

  const delivery = sfSummary
    ? buildDelivery(sfSummary.stats, range.label)
    : [];
  const resolvedForDelivery =
    (sfSummary?.delivered ?? 0) +
    (sfSummary?.partial ?? 0) +
    (sfSummary?.cancelled ?? 0);
  const deliveryNote = !sfSummary
    ? "Store courier stats could not be loaded."
    : resolvedForDelivery > 0
      ? `${resolvedForDelivery} resolved of ${sfSummary.stats.total.count} booked for ${range.label} (booking date). Pending and approval parcels are excluded.`
      : `No delivered, partial, or cancelled parcels for ${range.label} (booking date).`;

  return {
    storeId,
    storeName,
    dateBasis: "booking_date",
    lastSyncedAt: sfSummary?.lastSyncedAt ?? null,
    rangeKey,
    rangeLabel: range.label,
    fromDate: from,
    toDate: to,
    generatedAt: new Date().toISOString(),
    currencySymbol,
    totalSales,
    totalOrders,
    topProducts: dashboard?.topProducts ?? [],
    topCustomers: dashboard?.topCustomers ?? [],
    sales,
    salesAvailable,
    salesNote,
    delivery,
    deliveryNote,
    salesSeries,
    courierStats: {
      total: totalSf,
      delivered,
      partial,
      cancelled,
      pending,
      successRate: sfSummary?.successRate ?? 0,
      cancelRate: sfSummary?.cancelRate ?? 0,
      returnRequestsCount: sfSummary?.returnRequests ?? 0,
    },
    operationStats: {
      exchangeCount,
      rescheduleCount,
      receivedCount,
      returnChargeTotal,
      barcodeReturnRatio:
        receivedCount > 0
          ? Math.round((receivedWithCharge / receivedCount) * 1000) / 10
          : 0,
    },
    employeePerformance: [...performance.values()]
      .sort((a, b) => b.completed - a.completed || b.assigned - a.assigned)
      .slice(0, 20),
    warnings,
  };
}
