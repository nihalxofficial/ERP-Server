import {
  getSteadfastBalance,
  getSteadfastPayments,
} from "../../utils/steadfast";
import { getStoreCourierSummary } from "../courier/courier-summary.service";
import { getAccountsData } from "../accounts/accounts.service";
import type { AccountsRangeKey } from "../../types";
import {
  anomalousWooOrderInfo,
  formatAnomalousOrdersWarning,
  getOrderStatusTotals,
  getOrdersPage,
  getProducts,
  getRecentOrders,
  getSalesReport,
  isAnomalousWooOrder,
} from "../../utils/woocommerce";
import { getCurrentStoreId, resolveIntegrationAvailability } from "../stores/stores.service";
import { getErpProductMetaMap } from "../products/products.stock";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import type {
  CourierTrendPoint,
  DashboardData,
  DashboardRange,
  DashboardRangeKey,
  DashboardReminder,
  DeliveryRatioMetric,
  FinancialMetric,
  OrderMetric,
  OrderMetricKey,
  OrderStatusTotal,
  RecentOrder,
  SalesPeriod,
  SalesPoint,
  SalesReport,
  SteadfastMetric,
  SteadfastParcelState,
  SteadfastParcelStateKey,
  SteadfastParcelStates,
  SteadfastPaymentItem,
  SteadfastPaymentRow,
  SteadfastRecentParcel,
  SteadfastStats,
  StockHealth,
  TopCustomer,
  TopProduct,
  WooOrder,
  WooProduct,
} from "../../types";

const WOO_REVENUE_DAYS = 30;
const WOO_ORDER_PAGES = 5;

const ORDER_METRICS: Array<
  Pick<OrderMetric, "key" | "label" | "tone" | "source">
> = [
  { key: "total", label: "Total Orders", tone: "indigo", source: "woo" },
  { key: "pending", label: "Pending Orders", tone: "amber", source: "woo" },
  { key: "confirmed", label: "Confirmed Orders", tone: "blue", source: "woo" },
  { key: "cancelled", label: "Cancelled Orders", tone: "rose", source: "woo" },
];

const RANGE_LABELS: Record<DashboardRangeKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  "7days": "Last 7 days",
  "30days": "Last 30 days",
  "6months": "Last 6 months",
  "1year": "Last 12 months",
  all: "All time",
};

function emptySales(): Record<SalesPeriod, SalesPoint[]> {
  return { daily: [], weekly: [], monthly: [] };
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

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

function shortWeekday(dateKey: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${dateKey}T00:00:00.000Z`));
}

function shortMonth(monthKey: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${monthKey}-01T00:00:00.000Z`));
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

function formatParcelDate(value: string | undefined, timeZone: string): string {
  if (!value) {
    return "—";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10);
  }

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return value.slice(0, 10);
  }
}

function resolveRange(
  key: DashboardRangeKey,
  todayKey: string,
): DashboardRange {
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

function buildSalesSeries(
  dailyTotals: Record<string, number>,
  monthlyTotals: Record<string, number>,
  todayKey: string,
): Record<SalesPeriod, SalesPoint[]> {
  const amountFor = (date: string) => dailyTotals[date] ?? 0;

  const daily = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(todayKey, index - 6);
    return { label: shortWeekday(date), amount: amountFor(date) };
  });

  const oldestWeekDate = addDays(todayKey, -27);
  const weekly = Array.from({ length: 4 }, (_, week) => {
    let amount = 0;
    for (let day = 0; day < 7; day += 1) {
      amount += amountFor(addDays(oldestWeekDate, week * 7 + day));
    }
    return { label: `Week ${week + 1}`, amount };
  });

  const [year, month] = todayKey.split("-").map(Number);
  const monthly = Array.from({ length: 6 }, (_, index) => {
    const monthKey = new Date(Date.UTC(year, month - 6 + index, 1))
      .toISOString()
      .slice(0, 7);
    const directMonthTotal = monthlyTotals[monthKey];
    const amount =
      directMonthTotal !== undefined
        ? directMonthTotal
        : Object.entries(dailyTotals).reduce(
            (sum, [date, sales]) =>
              date.startsWith(`${monthKey}-`) ? sum + sales : sum,
            0,
          );
    return { label: shortMonth(monthKey), amount };
  });

  return { daily, weekly, monthly };
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  return undefined;
}

function buildOrderOverview(totals: OrderStatusTotal[] | null): OrderMetric[] {
  const counts = totals
    ? new Map(totals.map((item) => [item.slug, item.total]))
    : null;
  const wooValue = (slug: string) => {
    if (!counts) return null;
    const value = counts.get(slug);
    return value === undefined ? null : value;
  };

  const values: Record<
    OrderMetricKey,
    { value: number | null; note: string }
  > = {
    total: {
      value: totals ? totals.reduce((sum, item) => sum + item.total, 0) : null,
      note: totals
        ? "WOO: all WooCommerce order statuses."
        : "WOO: order totals could not be loaded.",
    },
    pending: {
      value: wooValue("pending"),
      note: "WOO: pending orders awaiting payment.",
    },
    confirmed: {
      value: wooValue("processing"),
      note: 'WOO: mapped to WooCommerce "processing" orders.',
    },
    cancelled: {
      value: wooValue("cancelled"),
      note: "WOO: cancelled orders.",
    },
  };

  return ORDER_METRICS.map((metric) => ({
    ...metric,
    ...values[metric.key],
  }));
}

function buildFinancial(
  ledger: {
    revenue: number;
    profit: number;
    receivable: number;
    label: string;
  } | null,
): FinancialMetric[] {
  return [
    {
      label: "Revenue",
      amount: ledger ? ledger.revenue : null,
      subtitle: ledger ? ledger.label : "Range gross order value",
      note: ledger
        ? "Delivered order total (COD/wallet, incl. delivery) minus refunds for the selected range."
        : "Revenue could not be loaded.",
      source: "woo",
    },
    {
      label: "Net Profit",
      amount: ledger ? ledger.profit : null,
      subtitle: ledger ? `${ledger.label} cash-basis` : "Cash-basis",
      note: ledger
        ? "SteadFast payouts + wallet money − refunds − delivered cost − expenses; fees already inside payout."
        : "Cash profit could not be loaded.",
      source: "sf",
    },
    {
      label: "Receivable",
      amount: ledger ? ledger.receivable : null,
      subtitle: ledger ? `${ledger.label} SteadFast balance` : "SteadFast balance",
      note: ledger
        ? "Current SteadFast balance owed (already net of courier charges)."
        : "Receivable could not be loaded.",
      source: "sf",
    },
  ];
}

function parcelRecipientName(order: WooOrder): string {
  const billing = order.billing ?? {};
  const shipping = order.shipping ?? {};
  const name = [
    billing.first_name || shipping.first_name,
    billing.last_name || shipping.last_name,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || billing.company || shipping.company || "";
}

function parcelRecipientPhone(order: WooOrder): string {
  const billing = order.billing ?? {};
  const shipping = order.shipping ?? {};
  return String(billing.phone || shipping.phone || "").trim();
}

export function buildSales(
  dailyReport: SalesReport | null,
  monthlyReport: SalesReport | null,
  todayKey: string,
) {
  if (!dailyReport && !monthlyReport) {
    return {
      sales: emptySales(),
      available: false,
      note: "WOO: sales report could not be loaded.",
    };
  }

  const dailyTotals = Object.fromEntries(
    Object.entries(dailyReport?.totals ?? {}).map(([date, total]) => [
      date,
      total.sales,
    ]),
  );

  const monthlyTotals: Record<string, number> = {};

  for (const [key, total] of Object.entries(monthlyReport?.totals ?? {})) {
    const monthKey = key.slice(0, 7);
    monthlyTotals[monthKey] = (monthlyTotals[monthKey] ?? 0) + total.sales;
  }

  return {
    sales: buildSalesSeries(dailyTotals, monthlyTotals, todayKey),
    available: true,
    note: undefined,
  };
}

function refundSplit(order: WooOrder): {
  total: number;
  byKey: Map<number, number>;
} {
  let total = 0;
  const byKey = new Map<number, number>();

  for (const refund of order.refunds ?? []) {
    total += Math.abs(Number(refund.total) || 0);

    for (const line of refund.line_items ?? []) {
      const key =
        Number(line.variation_id) > 0
          ? Number(line.variation_id)
          : Number(line.product_id);
      if (!key) continue;
      const amount = Math.abs(Number(line.refund_total ?? line.total) || 0);
      byKey.set(key, (byKey.get(key) ?? 0) + amount);
    }
  }

  return { total, byKey };
}

function buildTopProducts(
  orders: WooOrder[] | null,
  startKey: string,
): TopProduct[] {
  if (!orders) {
    return [];
  }

  const products = new Map<number, TopProduct>();

  for (const order of orders) {
    if (isAnomalousWooOrder(order)) {
      continue;
    }
    if (order.date_created.slice(0, 10) < startKey) {
      continue;
    }

    if (["pending", "cancelled", "refunded", "failed"].includes(order.status)) {
      continue;
    }

    const refund = refundSplit(order);
    const allocatedRefund = [...refund.byKey.values()].reduce(
      (sum, value) => sum + value,
      0,
    );
    const unallocatedRefund = Math.max(0, refund.total - allocatedRefund);
    const lineTotal = (order.line_items ?? []).reduce(
      (sum, item) => sum + (Number(item.total) || 0),
      0,
    );

    for (const item of order.line_items ?? []) {
      const quantity = Number(item.quantity) || 0;

      if (quantity <= 0) {
        continue;
      }

      const grossRevenue = Number(item.total) || 0;
      const itemKey =
        Number(item.variation_id) > 0
          ? Number(item.variation_id)
          : Number(item.product_id);
      const itemRefund = Math.min(
        grossRevenue,
        (refund.byKey.get(itemKey) ?? 0) +
          (lineTotal > 0 ? unallocatedRefund * (grossRevenue / lineTotal) : 0),
      );
      const revenue = Math.max(0, grossRevenue - itemRefund);
      const existing = products.get(item.product_id);

      if (existing) {
        existing.quantity += quantity;
        existing.revenue += revenue;
      } else {
        products.set(item.product_id, {
          id: item.product_id,
          name: item.name?.trim() || `Product #${item.product_id}`,
          quantity,
          revenue,
        });
      }
    }
  }

  return [...products.values()]
    .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
    .slice(0, 5);
}

function orderCustomer(order: WooOrder): string {
  const name = [order.billing?.first_name, order.billing?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();

  return name || order.billing?.company || order.billing?.email || "Guest";
}

function buildRecentOrders(
  orders: WooOrder[] | null,
  startKey: string,
  timeZone: string,
): RecentOrder[] {
  if (!orders) {
    return [];
  }

  return orders
    .filter(
      (order) =>
        !isAnomalousWooOrder(order) &&
        order.date_created.slice(0, 10) >= startKey,
    )
    .sort((a, b) => b.date_created.localeCompare(a.date_created))
    .slice(0, 6)
    .map((order) => ({
      id: order.id,
      number: order.number || `#${order.id}`,
      customer: orderCustomer(order),
      status: order.status,
      total: Number(order.total) || 0,
      date: order.date_created,
      dateLabel: formatParcelDate(order.date_created, timeZone),
    }));
}

function buildTopCustomers(
  orders: WooOrder[] | null,
  startKey: string,
): TopCustomer[] {
  if (!orders) {
    return [];
  }

  const customers = new Map<string, TopCustomer>();

  for (const order of orders) {
    if (isAnomalousWooOrder(order)) {
      continue;
    }
    if (order.date_created.slice(0, 10) < startKey) {
      continue;
    }

    if (["pending", "cancelled", "refunded", "failed"].includes(order.status)) {
      continue;
    }

    const name = orderCustomer(order);
    const key = order.billing?.email?.toLowerCase() || name || `order-${order.id}`;
    const spend = Math.max(0, (Number(order.total) || 0) - refundSplit(order).total);
    const existing = customers.get(key);

    if (existing) {
      existing.orders += 1;
      existing.spend += spend;
    } else {
      customers.set(key, { key, name, orders: 1, spend });
    }
  }

  return [...customers.values()]
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 5);
}

async function buildStockHealth(products: WooProduct[]): Promise<StockHealth> {
  let lowStock = 0;
  let outOfStock = 0;
  const stockMap = await getErpProductMetaMap(
    products.map((product) => product.id),
  );

  for (const product of products) {
    const meta = stockMap.get(product.id);
    if (meta && meta.isSized && meta.sizes.length > 0) {
      // Count size-wise rows (the "" row of a sized product is excluded).
      for (const sizeRow of meta.sizes) {
        if (sizeRow.stock <= 0) outOfStock += 1;
        else if (sizeRow.stock <= 2) lowStock += 1;
      }
    } else {
      const stock = meta?.stock ?? 10;
      if (stock <= 0) outOfStock += 1;
      else if (stock <= 2) lowStock += 1;
    }
  }

  return {
    totalProducts: products.length,
    lowStock,
    outOfStock,
  };
}

function buildPayments(
  payments: SteadfastPaymentItem[],
  timeZone: string,
): SteadfastPaymentRow[] {
  return payments.slice(0, 5).map((payment, index) => {
    const rawDate =
      payment.paid_at || payment.created_at || payment.date || "";

    return {
      id: String(payment.payment_id ?? payment.id ?? `payout-${index + 1}`),
      amount: toNumber(payment.amount ?? payment.paid_amount) ?? 0,
      method: payment.method || payment.payment_method || "—",
      parcels:
        toNumber(payment.parcel_count ?? payment.parcels_count) ?? null,
      date: rawDate,
      dateLabel: formatParcelDate(rawDate, timeZone),
    };
  });
}

function lastSixMonthBuckets(todayKey: string): Array<{
  label: string;
  startDate: string;
  endDate: string;
}> {
  const [year, month] = todayKey.split("-").map(Number);

  return Array.from({ length: 6 }, (_, index) => {
    const start = new Date(Date.UTC(year, month - 6 + index, 1));
    const end = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
    );
    const monthKey = start.toISOString().slice(0, 7);

    return {
      label: shortMonth(monthKey),
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
    };
  });
}

function money(amount: number, currencySymbol: string): string {
  return `${currencySymbol}${Math.round(amount).toLocaleString("en-US")}`;
}

function buildSteadfastMetrics(
  balance: number | null,
  states: SteadfastParcelStates | null,
  stats: SteadfastStats | null,
  statsToday: SteadfastStats | null,
  activeReturnRequests: number | null,
  range: DashboardRange,
  currencySymbol: string,
): SteadfastMetric[] {
  const delivered = stats?.delivered.count ?? 0;
  const partial = stats?.partial.count ?? 0;
  const cancelled = stats?.cancelled.count ?? 0;

  const metrics: SteadfastMetric[] = [
    {
      label: "Booked Today",
      value: statsToday ? statsToday.total.count : null,
      note: "Parcels booked today in this store (booking date).",
      tone: "indigo",
    },
    {
      label: "Booked",
      value: stats ? stats.total.count : null,
      note: `Parcels booked in ${range.label} (booking date).`,
      tone: "blue",
    },
    {
      label: "Delivered",
      value: stats ? delivered : null,
      subtitle: stats ? money(stats.delivered.cod_amount, currencySymbol) : undefined,
      note: `Delivered in ${range.label} (booking date).`,
      tone: "emerald",
    },
    {
      label: "Partial Delivery",
      value: stats ? partial : null,
      subtitle: stats ? money(stats.partial.cod_amount, currencySymbol) : undefined,
      note: `Partial deliveries in ${range.label} (booking date).`,
      tone: "amber",
    },
    {
      label: "Cancelled",
      value: stats ? cancelled : null,
      subtitle: stats ? money(stats.cancelled.cod_amount, currencySymbol) : undefined,
      note: `Cancelled in ${range.label} (booking date).`,
      tone: "rose",
    },
    {
      label: "In Transit",
      value: states ? states.delivery_processing.count : null,
      note: "Parcels in delivery processing for this store.",
      tone: "amber",
    },
    {
      label: "Active Returns",
      value: activeReturnRequests,
      subtitle: "Pending / processing",
      note: "Active return requests for this store.",
      tone: "rose",
    },
  ];

  metrics.push({
    label: "Current Balance",
    value: balance,
    subtitle: "Steadfast account (all stores)",
    note: "Account-wide balance returned by SteadFast /get_balance.",
    tone: "indigo",
  });

  return metrics;
}

function buildParcelStates(
  states: SteadfastParcelStates | null,
): SteadfastParcelState[] {
  if (!states) {
    return [];
  }

  return [
    {
      state: "in_review",
      label: "In Review",
      count: states.in_review.count,
      codAmount: states.in_review.cod_amount,
    },
    {
      state: "delivery_processing",
      label: "Delivery Processing",
      count: states.delivery_processing.count,
      codAmount: states.delivery_processing.cod_amount,
    },
    {
      state: "cod_processing",
      label: "COD Processing",
      count: states.cod_processing.count,
      codAmount: states.cod_processing.cod_amount,
    },
    {
      state: "return_requests",
      label: "Return Requests",
      count: states.return_requests.count,
      codAmount: 0,
    },
  ];
}

export function buildDelivery(
  stats: SteadfastStats | null,
  rangeLabel: string,
): DeliveryRatioMetric[] {
  const delivered = stats?.delivered.count ?? 0;
  const partial = stats?.partial.count ?? 0;
  const cancelled = stats?.cancelled.count ?? 0;
  const resolved = delivered + partial + cancelled;
  const share = (count: number) =>
    resolved > 0 ? roundOne((count / resolved) * 100) : null;

  return [
    {
      label: "Delivery Success Rate",
      percentage: share(delivered),
      tone: "emerald",
      source: "sf",
      note: `Delivered share of resolved parcels (${rangeLabel}).`,
    },
    {
      label: "Cancel Ratio",
      percentage: share(cancelled),
      tone: "rose",
      source: "sf",
      note: `Cancelled share of resolved parcels (${rangeLabel}).`,
    },
    {
      label: "Partial Delivery Rate",
      percentage: share(partial),
      tone: "amber",
      source: "sf",
      note: `Partial delivery share of resolved parcels (${rangeLabel}).`,
    },
  ];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error.";
}

function buildNotes(
  range: DashboardRange,
  wooRange: DashboardRange,
  wooConfigured: boolean,
  sfConfigured: boolean,
): string[] {
  const notes = [
    "WOO order counts and Revenue are all-time.",
    `WooCommerce store activity covers ${wooRange.label}; stock health is current.`,
    `SF statistics cover ${range.label} by booking date (when the parcel was booked in ERP).`,
    "SF counts, COD, outcome rates, parcel states, courier trend, and latest parcels are computed from this store's CourierBooking rows.",
    "Latest payouts are read from /payments; the documented API does not expose a date filter for payouts.",
    "Top Products, Recent Orders, and Top Customers come from WooCommerce orders.",
    "Partial deliveries are counted as Partial Delivery, not Delivered.",
    "SteadFast /stats does not expose completed returns; the live pipeline shows active Return Requests only.",
    "No reschedule endpoint is documented by SteadFast, so reschedule history is not shown.",
    "Gross Profit is not shown because WooCommerce core does not expose a profit endpoint.",
    'Confirmed Orders is mapped to WOO "processing" orders.',
  ];

  if (!wooConfigured) {
    notes.push("WOO metrics are unavailable until WooCommerce keys are configured.");
  }

  if (!sfConfigured) {
    notes.push("SF metrics are unavailable until SteadFast API keys are configured.");
  }

  return notes;
}

export interface SteadfastRangeSnapshot {
  range: DashboardRange;
  stats: SteadfastStats;
  delivery: DeliveryRatioMetric[];
  deliveryNote: string;
  hasData: boolean;
  emptyReason: string | null;
}

export interface WooRangeSnapshot {
  range: DashboardRange;
  recentOrders: RecentOrder[];
  topProducts: TopProduct[];
  topProductsNote: string;
  topCustomers: TopCustomer[];
}

const RANGE_FILTER_CACHE_MS = 60_000;
const sfRangeCache = new Map<
  string,
  { expires: number; value: SteadfastRangeSnapshot }
>();
const wooRangeCache = new Map<
  string,
  { expires: number; value: WooRangeSnapshot }
>();

// Lightweight request used by the dashboard range tabs.
// Only SteadFast stats are fetched; the rest of the page stays untouched.
export async function getSteadfastRangeSnapshot(
  rangeKey: DashboardRangeKey = "6months",
): Promise<SteadfastRangeSnapshot> {
  const availability = await resolveIntegrationAvailability();
  const storeId = await getCurrentStoreId();
  const cacheKey = `${storeId ?? 0}:${rangeKey}`;
  const cached = sfRangeCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return cached.value;
  }

  const timeZone = availability.timeZone;
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveRange(rangeKey, todayKey);
  const summary = await getStoreCourierSummary({
    storeId,
    startDate: range.startDate,
    endDate: range.endDate,
    timeZone,
  });
  const stats = summary.stats;
  const delivered = summary.delivered;
  const partial = summary.partial;
  const cancelled = summary.cancelled;
  const resolved = summary.resolved;
  const currencySymbol = availability.currencySymbol;
  const delivery = buildDelivery(stats, range.label);
  const deliveryNote =
    resolved > 0
      ? `${resolved} resolved of ${stats.total.count} booked in ${range.label} (booking date). Pending and approval parcels are excluded. Total COD ${money(stats.total.cod_amount, currencySymbol)}.`
      : `No delivered, partial, or cancelled parcels in ${range.label} (booking date).`;
  const hasData = stats.total.count > 0 || resolved > 0;

  const snapshot: SteadfastRangeSnapshot = {
    range,
    stats,
    delivery,
    deliveryNote,
    hasData,
    emptyReason: hasData
      ? null
      : `No parcels found for ${range.label} (booking date). Try a wider range.`,
  };

  sfRangeCache.set(cacheKey, {
    expires: Date.now() + RANGE_FILTER_CACHE_MS,
    value: snapshot,
  });

  return snapshot;
}

// Lightweight request used by the Store Activity range tab.
// Only orders for the selected range are fetched.
export async function getWooRangeSnapshot(
  rangeKey: DashboardRangeKey = "6months",
): Promise<WooRangeSnapshot> {
  const availability = await resolveIntegrationAvailability();
  if (!availability.wooConfigured) {
    throw createAppError("WooCommerce is not configured.", 503);
  }

  const storeId = await getCurrentStoreId();
  const cacheKey = `${storeId ?? 0}:${rangeKey}`;
  const cached = wooRangeCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return cached.value;
  }

  const timeZone = availability.timeZone;
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveRange(rangeKey, todayKey);
  const { orders } = await getRecentOrders(range.startDate, WOO_ORDER_PAGES);
  const safeOrders = orders.filter((order) => !isAnomalousWooOrder(order));
  const topProducts = buildTopProducts(safeOrders, range.startDate);
  const recentOrders = buildRecentOrders(safeOrders, range.startDate, timeZone);
  const topCustomers = buildTopCustomers(safeOrders, range.startDate);

  const snapshot: WooRangeSnapshot = {
    range,
    recentOrders,
    topProducts,
    topProductsNote:
      topProducts.length === 0
        ? `No product sales in ${range.label}.`
        : `Top 5 by units sold · ${range.label}.`,
    topCustomers,
  };

  wooRangeCache.set(cacheKey, {
    expires: Date.now() + RANGE_FILTER_CACHE_MS,
    value: snapshot,
  });

  return snapshot;
}

export async function getDashboardData(
  rangeKey: DashboardRangeKey = "6months",
  wooRangeKey: DashboardRangeKey = "6months",
  options: { isAdmin?: boolean } = {},
): Promise<DashboardData> {
  const isAdmin = Boolean(options.isAdmin);
  const generatedAt = new Date().toISOString();
  const availability = await resolveIntegrationAvailability();
  const woocommerce = {
    configured: availability.wooConfigured,
    missing: availability.wooConfigured ? [] : ["WooCommerce store credentials"],
  };
  const steadfast = {
    configured: availability.steadfastConfigured,
    missing: availability.steadfastConfigured ? [] : ["SteadFast credentials"],
  };
  const timeZone = availability.timeZone;
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveRange(rangeKey, todayKey);
  const wooRange = resolveRange(wooRangeKey, todayKey);
  const currencySymbol = availability.currencySymbol;
  const warnings: string[] = [];
  const notes = buildNotes(
    range,
    wooRange,
    woocommerce.configured,
    steadfast.configured,
  );
  const wooStartKey = addDays(todayKey, -(WOO_REVENUE_DAYS - 1));
  const ordersStartKey = wooRange.startDate;

  let totals: OrderStatusTotal[] | null = null;
  let report: SalesReport | null = null;
  let monthlyReport: SalesReport | null = null;
  let orders: WooOrder[] | null = null;
  let products: WooProduct[] = [];

  if (woocommerce.configured) {
    const [
      totalsResult,
      dailyResult,
      monthlyResult,
      ordersResult,
      productsResult,
    ] = await Promise.allSettled([
      getOrderStatusTotals(),
      getSalesReport(wooStartKey, todayKey),
      getSalesReport(firstDayMonthsAgo(todayKey, 5), todayKey),
      getRecentOrders(ordersStartKey, WOO_ORDER_PAGES),
      getProducts(),
    ]);

    totals = totalsResult.status === "fulfilled" ? totalsResult.value : null;
    report = dailyResult.status === "fulfilled" ? dailyResult.value : null;
    monthlyReport =
      monthlyResult.status === "fulfilled" ? monthlyResult.value : null;
    orders =
      ordersResult.status === "fulfilled" ? ordersResult.value.orders : null;
    products =
      productsResult.status === "fulfilled"
        ? productsResult.value.products
        : [];
    const excludedSalesOrders = [
      ...(report?.excludedOrders ?? []),
      ...(monthlyReport?.excludedOrders ?? []),
    ];
    if (excludedSalesOrders.length > 0) {
      warnings.push(formatAnomalousOrdersWarning(excludedSalesOrders));
    }
    if (orders) {
      const anomalousOrders = orders
        .map(anomalousWooOrderInfo)
        .filter((item): item is NonNullable<typeof item> => item !== null);
      if (anomalousOrders.length > 0) {
        warnings.push(formatAnomalousOrdersWarning(anomalousOrders));
        orders = orders.filter((order) => !isAnomalousWooOrder(order));
      }
    }
    if (
      ordersResult.status === "fulfilled" &&
      ordersResult.value.truncated
    ) {
      warnings.push(
        "WOO orders: only the newest orders were loaded; older orders in this range are excluded.",
      );
    }
    if (
      productsResult.status === "fulfilled" &&
      productsResult.value.failedPages > 0
    ) {
      warnings.push(
        `WOO products: ${productsResult.value.failedPages} product page(s) could not be loaded; stock/cost data may be incomplete.`,
      );
    }

    if (totalsResult.status === "rejected") {
      warnings.push(`WOO order totals: ${errorMessage(totalsResult.reason)}`);
    }
    if (dailyResult.status === "rejected") {
      warnings.push(`WOO sales report: ${errorMessage(dailyResult.reason)}`);
    }
    if (monthlyResult.status === "rejected") {
      warnings.push(`WOO monthly sales: ${errorMessage(monthlyResult.reason)}`);
    }
    if (ordersResult.status === "rejected") {
      warnings.push(`WOO orders: ${errorMessage(ordersResult.reason)}`);
    }
    if (productsResult.status === "rejected") {
      warnings.push(`WOO product costs: ${errorMessage(productsResult.reason)}`);
    }
  }

  const storeId = await getCurrentStoreId();
  const storeRow = storeId
    ? await prisma.store
        .findUnique({ where: { id: storeId }, select: { name: true } })
        .catch(() => null)
    : null;
  const storeName = storeRow?.name || (storeId ? `Store #${storeId}` : "");
  let lastSyncedAt: string | null = null;
  let balance: number | null = null;
  let parcelStates: SteadfastParcelStates | null = null;
  let stats: SteadfastStats | null = null;
  let statsToday: SteadfastStats | null = null;
  let payments: SteadfastPaymentItem[] = [];
  let activeReturnRequests: number | null = null;
  let courierTrend: CourierTrendPoint[] = [];
  let steadfastRecentParcels: SteadfastRecentParcel[] = [];

  const buckets = lastSixMonthBuckets(todayKey);
  const [rangeSummaryRes, todaySummaryRes, allTimeSummaryRes, balanceRes, paymentsRes] =
    await Promise.allSettled([
      getStoreCourierSummary({
        storeId,
        startDate: range.startDate,
        endDate: range.endDate,
        timeZone,
        latestLimit: 12,
      }),
      getStoreCourierSummary({
        storeId,
        startDate: todayKey,
        endDate: todayKey,
        timeZone,
        latestLimit: 0,
      }),
      getStoreCourierSummary({
        storeId,
        startDate: buckets[0]?.startDate ?? range.startDate,
        endDate: todayKey,
        timeZone,
        latestLimit: 0,
      }),
      steadfast.configured ? getSteadfastBalance() : Promise.resolve(null),
      steadfast.configured ? getSteadfastPayments() : Promise.resolve([]),
    ]);

  if (rangeSummaryRes.status === "fulfilled") {
    const summary = rangeSummaryRes.value;
    stats = summary.stats;
    parcelStates = summary.parcelStates;
    activeReturnRequests = summary.returnRequests;
    lastSyncedAt = summary.lastSyncedAt;

    const orderById = new Map<number, WooOrder>(
      (orders ?? []).map((order) => [order.id, order]),
    );
    const missingOrderIds = Array.from(
      new Set(
        summary.latestParcels
          .map((row) => row.orderId)
          .filter(
            (id): id is number =>
              typeof id === "number" && id > 0 && !orderById.has(id),
          ),
      ),
    );
    if (missingOrderIds.length > 0 && woocommerce.configured) {
      try {
        const { orders: extraOrders } = await getOrdersPage({
          page: 1,
          perPage: Math.min(100, missingOrderIds.length),
          include: missingOrderIds,
          status: "any",
        });
        for (const order of extraOrders) {
          orderById.set(order.id, order);
        }
      } catch {
        // Keep booking/order fallbacks when WooCommerce cannot be read.
      }
    }

    steadfastRecentParcels = summary.latestParcels.map((row) => {
      const order = row.orderId ? orderById.get(row.orderId) : undefined;
      const name = (row.recipientName || "").trim();
      const phone = (row.recipientPhone || "").trim();
      return {
        state: (
          ["in_review", "delivery_processing", "cod_processing", "return_requests"].includes(
            row.state,
          )
            ? row.state
            : "delivery_processing"
        ) as SteadfastParcelStateKey,
        stateLabel: row.stateLabel,
        invoice: row.invoice,
        consignmentId: row.consignmentId,
        trackingCode: row.trackingCode,
        recipientName:
          (name && name !== "—" ? name : order ? parcelRecipientName(order) : "") ||
          "—",
        recipientPhone:
          (phone && phone !== "—" ? phone : order ? parcelRecipientPhone(order) : "") ||
          "—",
        codAmount: row.codAmount,
        status: row.status,
        createdAt: row.createdAt,
        createdAtLabel: formatUpdatedAt(row.createdAt, timeZone),
      };
    });
  } else {
    warnings.push(`Store courier summary: ${errorMessage(rangeSummaryRes.reason)}`);
  }

  if (todaySummaryRes.status === "fulfilled") {
    statsToday = todaySummaryRes.value.stats;
  } else {
    warnings.push(`Store courier today stats: ${errorMessage(todaySummaryRes.reason)}`);
  }

  if (allTimeSummaryRes.status === "fulfilled") {
    const monthlyByKey = new Map(
      allTimeSummaryRes.value.monthlySeries.map((pt) => [pt.key, pt]),
    );
    courierTrend = buckets.map((bucket) => {
      const monthKey = bucket.startDate.slice(0, 7);
      const pt = monthlyByKey.get(monthKey);
      return {
        label: bucket.label,
        delivered: pt?.delivered ?? 0,
        cancelled: pt?.cancelled ?? 0,
        partial: pt?.partial ?? 0,
      };
    });
  } else {
    warnings.push("Store courier trend is partially unavailable.");
  }

  balance = balanceRes.status === "fulfilled" ? balanceRes.value : null;
  payments = paymentsRes.status === "fulfilled" ? paymentsRes.value : [];
  if (steadfast.configured && balanceRes.status === "rejected") {
    warnings.push(`SF balance: ${errorMessage(balanceRes.reason)}`);
  }
  if (steadfast.configured && paymentsRes.status === "rejected") {
    warnings.push(`SF payouts: ${errorMessage(paymentsRes.reason)}`);
  }

  const sales = buildSales(report, monthlyReport, todayKey);
  const topProducts = buildTopProducts(orders, wooRange.startDate);
  const topProductsNote = !woocommerce.configured
    ? "Add WooCommerce keys to load product sales."
    : !orders
      ? "WooCommerce orders could not be loaded."
      : topProducts.length === 0
        ? `No product sales in ${wooRange.label}.`
        : `Top 5 by units sold · ${wooRange.label}.`;
  const recentOrders = buildRecentOrders(orders, wooRange.startDate, timeZone);
  const topCustomers = buildTopCustomers(orders, wooRange.startDate);
  const stockHealth = await buildStockHealth(products);
  const paymentsRows = buildPayments(payments, timeZone);
  const paymentsNote = !steadfast.configured
    ? "SteadFast API is not configured."
    : paymentsRows.length === 0
      ? "No payouts returned yet."
      : "Latest 5 payouts.";
  const delivery = buildDelivery(stats, range.label);
  const steadfastMetrics = steadfast.configured
    ? buildSteadfastMetrics(
        balance,
        parcelStates,
        stats,
        statsToday,
        activeReturnRequests,
        range,
        currencySymbol,
      )
    : [];
  const steadfastParcelStates = buildParcelStates(parcelStates);

  const reminderStoreId = await getCurrentStoreId();
  const pendingReminders = await prisma.reminder
    .findMany({
      where: {
        status: "pending",
        ...(reminderStoreId ? { storeId: reminderStoreId } : {}),
      },
      orderBy: { dueAt: "asc" },
    })
    .catch(() => []);
  const todayReminders: DashboardReminder[] = pendingReminders
    .filter(
      (reminder) =>
        dateKeyInTimeZone(timeZone, reminder.dueAt) === todayKey,
    )
    .slice(0, 6)
    .map((reminder) => ({
      id: reminder.id,
      type: reminder.type,
      referenceId: reminder.referenceId,
      dueAt: reminder.dueAt.toISOString(),
      status: reminder.status,
      note: reminder.note,
    }));

  const delivered = stats?.delivered.count ?? 0;
  const partial = stats?.partial.count ?? 0;
  const cancelled = stats?.cancelled.count ?? 0;
  const resolved = delivered + partial + cancelled;
  const stateCount = parcelStates
    ? parcelStates.in_review.count +
      parcelStates.delivery_processing.count +
      parcelStates.cod_processing.count +
      parcelStates.return_requests.count
    : 0;

  const steadfastHasData =
    Boolean(stats && stats.total.count > 0) ||
    resolved > 0 ||
    stateCount > 0 ||
    steadfastRecentParcels.length > 0;

  const steadfastEmptyReason = !steadfast.configured
    ? "SteadFast API is not configured."
    : steadfastHasData
      ? null
      : balance !== null && balance > 0
        ? `No parcels found for ${range.label}. Current balance: ${money(balance, currencySymbol)}. Try a wider range.`
        : `No SteadFast parcels or balance found for ${range.label}. Try a wider range.`;

  const deliveryNote = !steadfast.configured
    ? "SteadFast API is not configured."
    : !stats
      ? "SteadFast statistics could not be loaded."
      : resolved > 0
        ? `${resolved} resolved of ${stats.total.count} booked in ${range.label}. Pending and approval parcels are excluded. Total COD ${money(stats.total.cod_amount, currencySymbol)}.`
        : `No delivered, partial, or cancelled parcels in ${range.label}.`;

  if (stats && stats.pending.count + stats.approval.count > 0) {
    notes.push(
      `${stats.pending.count} pending and ${stats.approval.count} awaiting approval in ${range.label} are excluded from the ratios.`,
    );
  }

  if (steadfast.configured && steadfastRecentParcels.length === 0) {
    notes.push(
      "Latest parcels cover the four live parcel states; no live parcels are available right now.",
    );
  }

  if (orders && orders.length >= WOO_ORDER_PAGES * 100) {
    notes.push(
      "Recent Orders, Top Products, and Top Customers use up to 500 recent WooCommerce orders.",
    );
  }

  if (steadfast.configured && stats) {
    const rangeDelivered = stats.delivered.count;
    const rangePartial = stats.partial.count;
    const rangeCancelled = stats.cancelled.count;
    const rangeResolved = rangeDelivered + rangePartial + rangeCancelled;
    const rangeHasData = stats.total.count > 0 || rangeResolved > 0;

    sfRangeCache.set(`${storeId ?? 0}:${range.key}`, {
      expires: Date.now() + RANGE_FILTER_CACHE_MS,
      value: {
        range,
        stats,
        delivery,
        deliveryNote,
        hasData: rangeHasData,
        emptyReason: rangeHasData
          ? null
          : `No SteadFast parcels found for ${range.label}. Try a wider range.`,
      },
    });
  }

  if (woocommerce.configured && orders) {
    wooRangeCache.set(`${storeId ?? 0}:${wooRange.key}`, {
      expires: Date.now() + RANGE_FILTER_CACHE_MS,
      value: {
        range: wooRange,
        recentOrders,
        topProducts,
        topProductsNote,
        topCustomers,
      },
    });
  }

  const ledger = await getAccountsData(range.key as AccountsRangeKey, 1, {
    isAdmin,
  })
    .then((data) => ({
      revenue: data.revenue,
      profit: data.netProfit,
      receivable: data.receivable,
      label: data.range.label,
    }))
    .catch(() => null);

  return {
    storeId,
    storeName,
    dateBasis: "booking_date",
    lastSyncedAt,
    generatedAt,
    updatedAt: formatUpdatedAt(generatedAt, timeZone),
    currencySymbol,
    orderOverview: buildOrderOverview(totals),
    financial: buildFinancial(ledger),
    steadfastMetrics,
    steadfastParcelStates,
    steadfastRecentParcels,
    steadfastRange: range,
    steadfastBalance: balance,
    steadfastAvailable: steadfast.configured,
    steadfastHasData,
    steadfastEmptyReason,
    topProducts,
    topProductsNote,
    wooRange,
    recentOrders,
    topCustomers,
    stockHealth,
    courierTrend,
    payments: paymentsRows,
    paymentsNote,
    sales: sales.sales,
    salesAvailable: sales.available,
    salesNote: sales.note,
    delivery,
    deliveryNote,
    todayReminders,
    warnings,
    notes,
    hasErrors: warnings.length > 0,
    integrations: { woocommerce, steadfast },
  };
}
