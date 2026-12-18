import { Buffer } from "node:buffer";
import type { WooCommerceConfig } from "../config/env";
import { createAppError } from "../middlewares/errorHandler";
import { resolveWooCommerceConfig } from "../modules/stores/stores.service";
import { serverFetch } from "./http";
import type {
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
  totals: Record<string, { sales: string; orders: number }>;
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
  for (const [date, value] of Object.entries(report.totals ?? {})) {
    const entry = value as { sales?: unknown; orders?: unknown };
    totals[date] = {
      sales: Number(entry.sales) || 0,
      orders: Number(entry.orders) || 0,
    };
  }

  return {
    totalSales: Number(report.total_sales) || 0,
    totalOrders: Number(report.total_orders) || 0,
    totals,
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
