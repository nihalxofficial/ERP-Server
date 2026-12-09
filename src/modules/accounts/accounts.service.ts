import { getCurrencyDisplay, getStoreTimeZone } from "../../config/env";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastParcelStates,
  getSteadfastPaymentDetail,
  getSteadfastPayments,
} from "../../utils/steadfast";
import {
  getOrdersPage,
  getProducts,
  getSalesReport,
} from "../../utils/woocommerce";
import { zonedDayRange } from "../../utils/timezone";
import type {
  AccountsData,
  AccountsMonthRow,
  AccountsPaymentDetail,
  AccountsPayout,
  AccountsRangeKey,
  ProductProfitRow,
  SteadfastPaymentItem,
  WooOrder,
  WooProduct,
} from "../../types";

const PER_PAGE = 50;
const MAX_ORDER_PAGES = 20;
const RANGE_LABELS: Record<AccountsRangeKey, string> = {
  "7days": "Last 7 days",
  "30days": "Last 30 days",
  "90days": "Last 90 days",
  "6months": "Last 6 months",
  "1year": "Last 12 months",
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

function resolveRange(key: AccountsRangeKey, todayKey: string) {
  const startDate =
    key === "7days"
      ? addDays(todayKey, -6)
      : key === "30days"
        ? addDays(todayKey, -29)
        : key === "90days"
          ? addDays(todayKey, -89)
          : key === "6months"
            ? firstDayMonthsAgo(todayKey, 5)
            : addDays(todayKey, -364);

  return {
    key,
    label: RANGE_LABELS[key],
    startDate,
    endDate: todayKey,
  };
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function productCost(product?: WooProduct): number | null {
  const raw = product?.cost_of_goods_sold?.values?.[0]?.defined_value;
  if (raw === undefined || raw === null || raw === "") return null;
  const cost = Number(raw);
  return Number.isFinite(cost) && cost >= 0 ? cost : null;
}

function formatDate(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

function monthLabel(key: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key}-01T00:00:00.000Z`));
}

async function loadOrders(
  startDate: string,
  endDate: string,
): Promise<{ orders: WooOrder[]; truncated: boolean }> {
  const orders: WooOrder[] = [];
  let truncated = false;

  for (let page = 1; page <= MAX_ORDER_PAGES; page += 1) {
    const result = await getOrdersPage({
      page,
      perPage: PER_PAGE,
      status: "any",
      after: `${startDate}T00:00:00`,
      before: `${endDate}T23:59:59`,
    });

    orders.push(...result.orders);

    if (result.orders.length < PER_PAGE) break;

    if (page === MAX_ORDER_PAGES && result.total > MAX_ORDER_PAGES * PER_PAGE) {
      truncated = true;
    }
  }

  return { orders, truncated };
}

function mapPayouts(
  payments: SteadfastPaymentItem[],
  timeZone: string,
): AccountsPayout[] {
  return payments.map((payment, index) => {
    const date = payment.paid_at || payment.created_at || payment.date || "";
    return {
      id: String(payment.payment_id ?? payment.id ?? `payout-${index + 1}`),
      amount: toNumber(payment.amount ?? payment.paid_amount),
      method: payment.method || payment.payment_method || "—",
      parcels: payment.parcel_count ?? payment.parcels_count ?? null,
      dateLabel: date ? formatDate(date, timeZone) : "—",
    };
  });
}

export async function getPaymentDetail(
  paymentId: string,
): Promise<AccountsPaymentDetail> {
  const timeZone = getStoreTimeZone();
  const detail = await getSteadfastPaymentDetail(paymentId);

  return {
    id: detail.paymentId,
    amount: detail.amount,
    method: detail.method || "—",
    status: detail.status || "—",
    dateLabel: detail.paidAt ? formatDate(detail.paidAt, timeZone) : "—",
    parcels: detail.parcels,
  };
}

export async function getAccountsData(
  rangeKey: AccountsRangeKey = "30days",
  paymentsPage = 1,
): Promise<AccountsData> {
  const { currencySymbol } = getCurrencyDisplay();
  const timeZone = getStoreTimeZone();
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveRange(rangeKey, todayKey);
  const warnings: string[] = [];

  const [
    reportResult,
    ordersResult,
    productsResult,
    balanceResult,
    paymentsResult,
    statesResult,
    dbCostsResult,
    expensesResult,
  ] = await Promise.allSettled([
    getSalesReport(range.startDate, range.endDate),
    loadOrders(range.startDate, range.endDate),
    getProducts(10),
    getSteadfastBalance(),
    getSteadfastPayments(paymentsPage),
    getSteadfastParcelStates(),
    prisma.productCost.findMany(),
    prisma.expense.findMany({
      where: {
        date: {
          gte: zonedDayRange(range.startDate).start,
          lte: zonedDayRange(range.endDate).end,
        },
      },
    }),
  ]);

  if (reportResult.status === "rejected") {
    warnings.push("WooCommerce sales report could not be loaded.");
  }
  if (ordersResult.status === "rejected") {
    warnings.push("WooCommerce orders could not be loaded for profit.");
  }
  if (productsResult.status === "rejected") {
    warnings.push("WooCommerce product costs could not be loaded.");
  }
  if (balanceResult.status === "rejected") {
    warnings.push("SteadFast balance could not be loaded.");
  }
  if (paymentsResult.status === "rejected") {
    warnings.push("SteadFast payouts could not be loaded.");
  }
  if (statesResult.status === "rejected") {
    warnings.push("SteadFast parcel states could not be loaded.");
  }
  if (expensesResult.status === "rejected") {
    warnings.push("Expenses could not be loaded.");
  }

  const report = reportResult.status === "fulfilled" ? reportResult.value : null;
  const orderData =
    ordersResult.status === "fulfilled"
      ? ordersResult.value
      : { orders: [], truncated: false };
  const products =
    productsResult.status === "fulfilled" ? productsResult.value : [];
  const balance =
    balanceResult.status === "fulfilled" ? balanceResult.value : null;
  const payments =
    paymentsResult.status === "fulfilled" ? paymentsResult.value : [];
  const states =
    statesResult.status === "fulfilled" ? statesResult.value : null;
  const dbCosts = new Map<number, number>();
  if (dbCostsResult.status === "fulfilled") {
    for (const row of dbCostsResult.value) {
      dbCosts.set(row.productId, row.cost);
    }
  }

  const expenseRows =
    expensesResult.status === "fulfilled" ? expensesResult.value : [];
  const expensesTotal = expenseRows.reduce(
    (sum, expense) => sum + expense.amount,
    0,
  );
  const returnCharges = expenseRows
    .filter((expense) => expense.category === "Return")
    .reduce((sum, expense) => sum + expense.amount, 0);

  const productsById = new Map(products.map((product) => [product.id, product]));
  const productRows = new Map<number, ProductProfitRow>();
  const monthly = new Map<
    string,
    { orders: number; revenue: number; costedRevenue: number; cost: number }
  >();

  let productRevenue = 0;
  let costedRevenue = 0;
  let cogs = 0;

  const COUNTED_STATUSES = new Set(["processing", "completed", "on-hold"]);
  const countedOrders = orderData.orders.filter((order) =>
    COUNTED_STATUSES.has(order.status),
  );

  for (const order of countedOrders) {
    const month = order.date_created.slice(0, 7);
    const monthEntry = monthly.get(month) ?? {
      orders: 0,
      revenue: 0,
      costedRevenue: 0,
      cost: 0,
    };
    monthEntry.orders += 1;

    for (const item of order.line_items ?? []) {
      const quantity = toNumber(item.quantity);
      const revenue = toNumber(item.total);
      const product = productsById.get(item.product_id);
      const unitCost = productCost(product) ?? dbCosts.get(item.product_id) ?? null;
      const known = unitCost !== null;
      const cost = known ? unitCost * quantity : 0;

      productRevenue += revenue;
      monthEntry.revenue += revenue;

      if (known) {
        costedRevenue += revenue;
        cogs += cost;
        monthEntry.costedRevenue += revenue;
        monthEntry.cost += cost;
      }

      const row = productRows.get(item.product_id) ?? {
        productId: item.product_id,
        name: item.name || product?.name || `Product #${item.product_id}`,
        quantity: 0,
        revenue: 0,
        cost: 0,
        profit: 0,
        costKnown: known,
      };

      row.quantity += quantity;
      row.revenue += revenue;
      row.cost += cost;
      row.costKnown = row.costKnown && known;
      productRows.set(item.product_id, row);
    }

    monthly.set(month, monthEntry);
  }

  const rows = Array.from(productRows.values())
    .map((row) => ({
      ...row,
      profit: row.costKnown ? row.revenue - row.cost : null,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const monthlyRows: AccountsMonthRow[] = Array.from(monthly.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => ({
      key,
      label: monthLabel(key),
      orders: entry.orders,
      revenue: entry.revenue,
      cost: entry.cost,
      profit: entry.costedRevenue - entry.cost,
    }));

  const revenue = report?.totalSales ?? 0;
  const orders = report?.totalOrders ?? 0;
  const grossProfit = costedRevenue - cogs;
  const coverage = productRevenue > 0 ? costedRevenue / productRevenue : 0;
  const codInTransit = states
    ? toNumber(states.in_review.cod_amount) +
      toNumber(states.delivery_processing.cod_amount) +
      toNumber(states.cod_processing.cod_amount)
    : 0;
  const payouts = mapPayouts(payments, timeZone);
  const payoutsTotal = payouts.reduce((sum, payment) => sum + payment.amount, 0);

  const notes = [
    "Revenue comes from the WooCommerce sales report for the selected range.",
    "COGS uses WooCommerce product cost values; products without a cost are excluded from profit and coverage.",
    "Net profit subtracts recorded expenses, including return charges, from gross profit.",
    "SteadFast payouts are settlements, not courier charges; a courier charge API is not exposed.",
  ];

  return {
    currencySymbol,
    range: {
      key: range.key,
      label: range.label,
      startDate: range.startDate,
      endDate: range.endDate,
    },
    revenue,
    orders,
    averageOrderValue: orders > 0 ? revenue / orders : 0,
    productRevenue,
    cogs,
    costedRevenue,
    grossProfit,
    expensesTotal,
    returnCharges,
    netProfit: grossProfit - expensesTotal,
    coverage,
    monthly: monthlyRows,
    productRows: rows,
    missingCostProducts: rows.filter((row) => !row.costKnown).length,
    balance,
    codInTransit,
    payouts,
    payoutsTotal,
    ordersScanned: orderData.orders.length,
    ordersTruncated: orderData.truncated,
    warnings,
    notes,
  };
}
