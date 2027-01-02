import { Buffer } from "node:buffer";
import type { WooCommerceConfig } from "../config/env";
import { createAppError } from "../middlewares/errorHandler";
import { resolveWooCommerceConfig } from "../modules/stores/stores.service";
import { serverFetch } from "./http";
import type {
  AnomalousWooOrder,
  OrderStatusTotal,
  SalesReport,
  WooOrder,
  WooOrderNote,
  WooProduct,
  WooProductCategory,
  WooProductVariation,
} from "../types";

interface OrderTotalResponse {
  slug: string;
  name: string;
  total: number | string;
}

interface SalesReportResponse {
  total_sales?: number | string;
  total_orders: number;
  totals_grouped_by?: string;
  totals: Record<
    string,
    { sales: string; orders: number; items?: number }
  >;
}

const REPORT_COUNTED_STATUSES = new Set(["processing", "completed", "on-hold"]);
const MAX_REASONABLE_LINE_QUANTITY = 10_000;
const MAX_REASONABLE_ORDER_TOTAL = 100_000_000;
const SUSPICIOUS_ITEMS_PER_ORDER = 500;
const SUSPICIOUS_AVERAGE_ORDER_VALUE = 10_000_000;
const PERIOD_ORDER_CONCURRENCY = 5;
const PERIOD_ORDER_RETRIES = 2;
const PERIOD_CORRECTION_CACHE_MS = 5 * 60 * 1000;

interface PeriodCorrection {
  sales: number;
  orders: number;
  excluded: AnomalousWooOrder[];
}

const periodCorrectionCache = new Map<
  string,
  { expiresAt: number; value: PeriodCorrection }
>();

export function anomalousWooOrderInfo(
  order: WooOrder,
): AnomalousWooOrder | null {
  const items = order.line_items ?? [];
  const quantity = items.reduce(
    (sum, item) => sum + Math.max(0, Number(item.quantity) || 0),
    0,
  );
  const total = Number(order.total) || 0;
  let reason = "";
  for (const item of items) {
    const lineQuantity = Math.max(0, Number(item.quantity) || 0);
    if (lineQuantity > MAX_REASONABLE_LINE_QUANTITY) {
      reason = `line quantity ${lineQuantity.toLocaleString("en-US")}`;
      break;
    }
  }
  if (!reason && Math.abs(total) > MAX_REASONABLE_ORDER_TOTAL) {
    reason = `order total ${total.toLocaleString("en-US")}`;
  }
  if (!reason) return null;
  return {
    orderId: order.id,
    orderNumber: String(order.number ?? order.id),
    quantity,
    total,
    reason,
  };
}

export function isAnomalousWooOrder(order: WooOrder): boolean {
  return anomalousWooOrderInfo(order) !== null;
}

export function formatAnomalousOrdersWarning(
  orders: AnomalousWooOrder[],
): string {
  const unique = Array.from(
    new Map(orders.map((order) => [order.orderId, order])).values(),
  );
  const listed = unique
    .slice(0, 5)
    .map(
      (order) =>
        `#${order.orderNumber} (qty ${order.quantity.toLocaleString("en-US")})`,
    )
    .join(", ");
  const more =
    unique.length > 5 ? ` and ${unique.length - 5} more` : "";
  return `Excluded ${unique.length} anomalous WooCommerce order${
    unique.length === 1 ? "" : "s"
  }: ${listed}${more}. Fix the order quantity/total in WooCommerce.`;
}

function headers(config: WooCommerceConfig): HeadersInit {
  return {
    Accept: "application/json",
    Authorization: `Basic ${Buffer.from(
      `${config.consumerKey}:${config.consumerSecret}`,
    ).toString("base64")}`,
  };
}

function baseUrl(config: WooCommerceConfig): string {
  return `${config.storeUrl}/wp-json/wc/v3`;
}

function writeHeaders(config: WooCommerceConfig): HeadersInit {
  return { ...headers(config), "Content-Type": "application/json" };
}

// Low-level write request for server action helpers.
export async function wooWrite<T>(
  path: string,
  method: "POST" | "PUT" | "DELETE",
  data?: unknown,
): Promise<T> {
  const config = await resolveWooCommerceConfig();
  const requestHeaders =
    data === undefined ? headers(config) : writeHeaders(config);

  return serverFetch<T>(`${baseUrl(config)}${path}`, {
    method,
    headers: requestHeaders,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}

// GET /wp-json/wc/v3/reports/orders/totals
export async function getOrderStatusTotals(): Promise<OrderStatusTotal[]> {
  const config = await resolveWooCommerceConfig();
  const data = await serverFetch<OrderTotalResponse[]>(
    `${baseUrl(config)}/reports/orders/totals`,
    { headers: headers(config) },
  );

  return data.map((item) => ({
    slug: item.slug,
    name: item.name,
    total: Number(item.total) || 0,
  }));
}

function isSalesEnvelope(
  value: unknown,
): value is { sales: SalesReportResponse } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "sales" in value
  );
}

function addDaysKey(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function periodDateBounds(
  key: string,
  dateMin: string,
  dateMax: string,
): { start: string; endExclusive: string } | null {
  const maxExclusive = addDaysKey(dateMax, 1);
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(key);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    const start = `${key}-01`;
    const nextMonth = new Date(Date.UTC(year, month, 1))
      .toISOString()
      .slice(0, 10);
    const clampedStart = start < dateMin ? dateMin : start;
    const clampedEnd = nextMonth < maxExclusive ? nextMonth : maxExclusive;
    return clampedStart < clampedEnd
      ? { start: clampedStart, endExclusive: clampedEnd }
      : null;
  }
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (dayMatch) {
    const nextDay = addDaysKey(key, 1);
    const clampedStart = key < dateMin ? dateMin : key;
    const clampedEnd = nextDay < maxExclusive ? nextDay : maxExclusive;
    return clampedStart < clampedEnd
      ? { start: clampedStart, endExclusive: clampedEnd }
      : null;
  }
  return null;
}

function isSuspiciousSalesPeriod(entry: {
  sales?: number;
  orders?: number;
  items?: number;
}): boolean {
  const sales = Number(entry.sales) || 0;
  const orders = Number(entry.orders) || 0;
  const items = Number(entry.items) || 0;
  if (orders <= 0) {
    return items > MAX_REASONABLE_LINE_QUANTITY || sales > MAX_REASONABLE_ORDER_TOTAL;
  }
  return (
    items > orders * SUSPICIOUS_ITEMS_PER_ORDER ||
    sales > orders * SUSPICIOUS_AVERAGE_ORDER_VALUE
  );
}

async function fetchPeriodOrderPage(
  page: number,
  after: string,
  before: string,
): Promise<WooOrder[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt < PERIOD_ORDER_RETRIES; attempt += 1) {
    try {
      const { orders } = await getOrdersPage({
        page,
        perPage: 100,
        status: "any",
        after,
        before,
      });
      return orders;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function fetchAllOrdersForPeriod(
  after: string,
  before: string,
): Promise<WooOrder[]> {
  const { orders: firstOrders, totalPages } = await getOrdersPage({
    page: 1,
    perPage: 100,
    status: "any",
    after,
    before,
  });
  const pageLimit = Math.min(Math.max(totalPages, 1), 100);
  const orders: WooOrder[] = [...firstOrders];
  for (
    let startPage = 2;
    startPage <= pageLimit;
    startPage += PERIOD_ORDER_CONCURRENCY
  ) {
    const pages = Array.from(
      {
        length: Math.min(
          PERIOD_ORDER_CONCURRENCY,
          pageLimit - startPage + 1,
        ),
      },
      (_, index) => startPage + index,
    );
    const batch = await Promise.all(
      pages.map((page) => fetchPeriodOrderPage(page, after, before)),
    );
    orders.push(...batch.flat());
  }
  return Array.from(new Map(orders.map((order) => [order.id, order])).values());
}

async function sanitizeSalesPeriod(options: {
  cacheKey: string;
  period: string;
  start: string;
  endExclusive: string;
}): Promise<PeriodCorrection> {
  const cached = periodCorrectionCache.get(options.cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const orders = await fetchAllOrdersForPeriod(
    `${options.start}T00:00:00`,
    `${options.endExclusive}T00:00:00`,
  );
  const excluded: AnomalousWooOrder[] = [];
  const anomalousIds = new Set<number>();
  for (const order of orders) {
    const info = anomalousWooOrderInfo(order);
    if (info) {
      excluded.push({ ...info, period: options.period });
      anomalousIds.add(order.id);
    }
  }
  const counted = orders.filter(
    (order) =>
      REPORT_COUNTED_STATUSES.has(order.status) &&
      !anomalousIds.has(order.id),
  );
  const correction: PeriodCorrection = {
    sales: counted.reduce((sum, order) => sum + (Number(order.total) || 0), 0),
    orders: counted.length,
    excluded,
  };
  periodCorrectionCache.set(options.cacheKey, {
    expiresAt: Date.now() + PERIOD_CORRECTION_CACHE_MS,
    value: correction,
  });
  return correction;
}

export async function getSalesReport(
  dateMin: string,
  dateMax: string,
): Promise<SalesReport> {
  const config = await resolveWooCommerceConfig();
  const query = new URLSearchParams({ date_min: dateMin, date_max: dateMax });
  const raw = await serverFetch<
    SalesReportResponse[] | SalesReportResponse | { sales: SalesReportResponse }
  >(`${baseUrl(config)}/reports/sales?${query.toString()}`, {
    headers: headers(config),
  });

  let report: SalesReportResponse | undefined;
  if (Array.isArray(raw)) {
    report = raw[0];
  } else if (isSalesEnvelope(raw)) {
    report = raw.sales;
  } else {
    report = raw as SalesReportResponse;
  }

  if (!report) {
    throw createAppError("WooCommerce returned an empty sales report.", 502);
  }

  const totals: SalesReport["totals"] = {};
  const excludedOrders: AnomalousWooOrder[] = [];
  const rawTotals = Object.entries(report.totals ?? {});
  for (const [date, value] of rawTotals) {
    const entry = value as {
      sales?: unknown;
      orders?: unknown;
      items?: unknown;
    };
    let sales = Number(entry.sales) || 0;
    let orders = Number(entry.orders) || 0;
    const items = Number(entry.items) || 0;
    if (isSuspiciousSalesPeriod({ sales, orders, items })) {
      const bounds = periodDateBounds(date, dateMin, dateMax);
      if (bounds) {
        try {
          const correction = await sanitizeSalesPeriod({
            cacheKey: `${config.storeUrl}|${bounds.start}|${bounds.endExclusive}`,
            period: date,
            start: bounds.start,
            endExclusive: bounds.endExclusive,
          });
          if (correction.excluded.length > 0) {
            sales = correction.sales;
            orders = correction.orders;
            excludedOrders.push(...correction.excluded);
          }
        } catch {
          // Keep the raw WooCommerce totals if the period cannot be checked.
        }
      }
    }
    totals[date] = { sales, orders };
  }

  const totalSales = Object.values(totals).reduce(
    (sum, item) => sum + item.sales,
    0,
  );
  const totalOrders = Object.values(totals).reduce(
    (sum, item) => sum + item.orders,
    0,
  );

  return {
    totalSales:
      Object.keys(totals).length > 0
        ? totalSales
        : Number(report.total_sales) || 0,
    totalOrders:
      Object.keys(totals).length > 0
        ? totalOrders
        : Number(report.total_orders) || 0,
    totals,
    ...(excludedOrders.length > 0 ? { excludedOrders } : {}),
  };
}

export async function getRecentOrders(
  afterDate: string,
  maxPages = 5,
): Promise<{ orders: WooOrder[]; truncated: boolean }> {
  const config = await resolveWooCommerceConfig();
  const perPage = 100;
  const orders: WooOrder[] = [];

  for (let page = 1; page <= maxPages; page += 1) {
    const query = new URLSearchParams({
      after: `${afterDate}T00:00:00`,
      per_page: String(perPage),
      page: String(page),
      status: "any",
      orderby: "date",
      order: "desc",
    });
    const data = await serverFetch<WooOrder[]>(
      `${baseUrl(config)}/orders?${query.toString()}`,
      { headers: headers(config) },
    );

    orders.push(...data);
    if (data.length < perPage) return { orders, truncated: false };
  }

  // Every fetched page was full, so older orders may exist beyond the cap.
  return { orders, truncated: true };
}

export async function getProducts(
  maxPages = 5,
): Promise<{ products: WooProduct[]; failedPages: number }> {
  const config = await resolveWooCommerceConfig();
  const perPage = 100;

  const fetchPage = (page: number) => {
    const query = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
      status: "any",
    });
    return serverFetch<WooProduct[]>(
      `${baseUrl(config)}/products?${query.toString()}`,
      { headers: headers(config) },
    );
  };

  const first = await fetchPage(1);
  if (first.length < perPage || maxPages <= 1) {
    return { products: first, failedPages: 0 };
  }

  const rest = await Promise.allSettled(
    Array.from({ length: maxPages - 1 }, (_, index) => fetchPage(index + 2)),
  );
  const failedPages = rest.filter((r) => r.status === "rejected").length;
  const products = [
    ...first,
    ...rest.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
  ];
  return { products, failedPages };
}

export async function getProductsPage(options: {
  page: number;
  perPage: number;
  search?: string;
  stockStatus?: "instock" | "outofstock";
  productType?: "simple" | "variable";
  include?: number[];
  exclude?: number[];
  orderby: "date" | "title" | "price";
  order: "asc" | "desc";
}): Promise<{ products: WooProduct[]; total: number; totalPages: number }> {
  if (options.include !== undefined && options.include.length === 0) {
    return { products: [], total: 0, totalPages: 0 };
  }

  const config = await resolveWooCommerceConfig();
  const query = new URLSearchParams({
    page: String(options.page),
    per_page: String(options.perPage),
    orderby: options.orderby,
    order: options.order,
    status: "any",
  });
  if (options.search) query.set("search", options.search);
  if (options.stockStatus) query.set("stock_status", options.stockStatus);
  if (options.productType) query.set("type", options.productType);
  if (options.include && options.include.length > 0) {
    query.set("include", options.include.join(","));
  }
  if (options.exclude && options.exclude.length > 0) {
    query.set("exclude", options.exclude.join(","));
  }

  const response = await fetch(
    `${baseUrl(config)}/products?${query.toString()}`,
    {
      headers: headers(config),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );

  if (!response.ok) {
    const message = await response.text();
    throw createAppError(
      `WooCommerce products request failed (${response.status}): ${message.slice(0, 200)}`,
      502,
    );
  }

  return {
    products: (await response.json()) as WooProduct[],
    total: Number(response.headers.get("x-wp-total") ?? 0),
    totalPages: Number(response.headers.get("x-wp-totalpages") ?? 0),
  };
}

export async function getProductById(id: number): Promise<WooProduct> {
  const config = await resolveWooCommerceConfig();
  return serverFetch<WooProduct>(`${baseUrl(config)}/products/${id}`, {
    headers: headers(config),
  });
}

export async function getProductVariations(
  productId: number,
): Promise<WooProductVariation[]> {
  const config = await resolveWooCommerceConfig();
  const variations: WooProductVariation[] = [];
  const perPage = 100;

  for (let page = 1; page <= 10; page += 1) {
    const query = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
    });
    const result = await serverFetch<WooProductVariation[]>(
      `${baseUrl(config)}/products/${productId}/variations?${query.toString()}`,
      { headers: headers(config) },
    );
    variations.push(...result);
    if (result.length < perPage) break;
  }

  return variations;
}

export async function getProductVariationById(
  productId: number,
  variationId: number,
): Promise<WooProductVariation> {
  const config = await resolveWooCommerceConfig();
  return serverFetch<WooProductVariation>(
    `${baseUrl(config)}/products/${productId}/variations/${variationId}`,
    { headers: headers(config) },
  );
}

export async function getProductCategories() {
  const config = await resolveWooCommerceConfig();
  const query = new URLSearchParams({
    per_page: "100",
    orderby: "name",
    order: "asc",
  });

  return serverFetch<WooProductCategory[]>(
    `${baseUrl(config)}/products/categories?${query.toString()}`,
    { headers: headers(config) },
  );
}



export async function getOrdersPage(options: {
  page?: number;
  perPage?: number;
  status?: string;
  search?: string;
  after?: string;
  before?: string;
  modifiedAfter?: string;
  orderby?: string;
  order?: "asc" | "desc";
  include?: number[];
}): Promise<{
  orders: WooOrder[];
  hasMore: boolean;
  total: number;
  totalPages: number;
}> {
  const config = await resolveWooCommerceConfig();
  const perPage = Math.min(Math.max(options.perPage ?? 20, 1), 100);
  const page = Math.max(options.page ?? 1, 1);

  if (options.include !== undefined) {
    if (options.include.length === 0) {
      return { orders: [], hasMore: false, total: 0, totalPages: 0 };
    }
  }

  const query = new URLSearchParams({
    per_page: String(perPage),
    page: String(page),
    orderby: options.orderby ?? "date",
    order: options.order ?? "desc",
  });
  if (options.include && options.include.length > 0) {
    query.set("include", options.include.join(","));
  }
  if (options.status && options.status !== "any") query.set("status", options.status);
  if (options.search) query.set("search", options.search);
  if (options.after) query.set("after", options.after);
  if (options.before) query.set("before", options.before);
  if (options.modifiedAfter) query.set("modified_after", options.modifiedAfter);

  const response = await fetch(
    `${baseUrl(config)}/orders?${query.toString()}`,
    {
      headers: headers(config),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) {
    const message = await response.text();
    throw createAppError(
      `WooCommerce orders request failed (${response.status}): ${message.slice(0, 200)}`,
      502,
    );
  }

  const data = (await response.json()) as WooOrder[];
  const total = Number(response.headers.get("x-wp-total") ?? data.length);
  const totalPages = Number(
    response.headers.get("x-wp-totalpages") ?? (data.length > 0 ? 1 : 0),
  );
  return { orders: data, hasMore: page < totalPages, total, totalPages };
}

export async function getOrderById(id: number): Promise<WooOrder> {
  const config = await resolveWooCommerceConfig();
  return serverFetch<WooOrder>(`${baseUrl(config)}/orders/${id}`, {
    headers: headers(config),
  });
}

export async function getOrderNotes(id: number): Promise<WooOrderNote[]> {
  const config = await resolveWooCommerceConfig();
  return serverFetch<WooOrderNote[]>(`${baseUrl(config)}/orders/${id}/notes`, {
    headers: headers(config),
  });
}
