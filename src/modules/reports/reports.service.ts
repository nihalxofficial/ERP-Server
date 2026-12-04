import {
  getCurrencyDisplay,
  getSteadfastStatus,
  getStoreTimeZone,
  getWooCommerceStatus,
} from "../../config/env";
import {
  getSteadfastReturnRequests,
  getSteadfastStats,
} from "../../utils/steadfast";
import { getSalesReport } from "../../utils/woocommerce";
import type { ReportRangeKey } from "./reports.validation";

export interface ReportsData {
  rangeKey: ReportRangeKey;
  rangeLabel: string;
  currencySymbol: string;
  totalSales: number;
  totalOrders: number;
  salesSeries: Array<{ label: string; sales: number; orders: number }>;
  courierStats: {
    total: number;
    delivered: number;
    partial: number;
    cancelled: number;
    pending: number;
    successRate: number | null;
    cancelRate: number | null;
    returnRequestsCount: number;
  };
  warnings: string[];
}

const RANGE_DAYS: Record<ReportRangeKey, { days: number; label: string }> = {
  "7days": { days: 7, label: "Last 7 days" },
  "30days": { days: 30, label: "Last 30 days" },
  "6months": { days: 180, label: "Last 6 months" },
  "1year": { days: 365, label: "Last 12 months" },
};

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
): Promise<ReportsData> {
  const { currencySymbol } = getCurrencyDisplay();
  const timeZone = getStoreTimeZone();
  const range = RANGE_DAYS[rangeKey];
  const from = dateKeyInZone(timeZone, -(range.days - 1));
  const to = dateKeyInZone(timeZone, 0);
  const warnings: string[] = [];

  const wooOk = getWooCommerceStatus().configured;
  const sfOk = getSteadfastStatus().configured;

  const [salesRes, sfStatsRes, sfReturnsRes] = await Promise.allSettled([
    wooOk ? getSalesReport(from, to) : Promise.resolve(null),
    sfOk ? getSteadfastStats(from, to) : Promise.resolve(null),
    sfOk ? getSteadfastReturnRequests(1) : Promise.resolve([]),
  ]);

  if (salesRes.status === "rejected") {
    warnings.push("WooCommerce sales report could not be loaded.");
  }
  if (sfStatsRes.status === "rejected") {
    warnings.push("SteadFast stats could not be loaded.");
  }

  const salesReport = salesRes.status === "fulfilled" ? salesRes.value : null;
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

  const sfStats = sfStatsRes.status === "fulfilled" ? sfStatsRes.value : null;
  const sfReturns =
    sfReturnsRes.status === "fulfilled" ? sfReturnsRes.value : [];

  const delivered = sfStats?.delivered.count ?? 0;
  const partial = sfStats?.partial.count ?? 0;
  const cancelled = sfStats?.cancelled.count ?? 0;
  const pending = sfStats?.pending.count ?? 0;
  const totalSf = sfStats?.total.count ?? 0;
  const resolved = delivered + partial + cancelled;

  return {
    rangeKey,
    rangeLabel: range.label,
    currencySymbol,
    totalSales,
    totalOrders,
    salesSeries,
    courierStats: {
      total: totalSf,
      delivered,
      partial,
      cancelled,
      pending,
      successRate:
        resolved > 0 ? Math.round((delivered / resolved) * 1000) / 10 : null,
      cancelRate:
        resolved > 0 ? Math.round((cancelled / resolved) * 1000) / 10 : null,
      returnRequestsCount: sfReturns.length,
    },
    warnings,
  };
}
