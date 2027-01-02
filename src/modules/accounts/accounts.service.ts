import { getCurrencyDisplay, getStoreTimeZone } from "../../config/env";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastPaymentDetail,
  getSteadfastPayments,
} from "../../utils/steadfast";
import { getStoreCourierSummary } from "../courier/courier-summary.service";
import {
  anomalousWooOrderInfo,
  formatAnomalousOrdersWarning,
  getOrdersPage,
  getProducts,
  isAnomalousWooOrder,
} from "../../utils/woocommerce";
import { zonedDayRange } from "../../utils/timezone";
import { getCurrentStoreId } from "../stores/stores.service";
import { notifyEvent } from "../notifications/notifications.service";
import { fromPaisa, toPaisa } from "../../utils/money";
import type {
  AccountsData,
  AccountsMonthRow,
  AccountsPaymentDetail,
  AccountsPayout,
  AccountsRangeKey,
  AnomalousWooOrder,
  ProductProfitRow,
  WooOrder,
  WooProduct,
} from "../../types";

const PER_PAGE = 100;
const ORDER_FETCH_CONCURRENCY = 5;
const ORDER_PAGE_ATTEMPTS = 2;
const RANGE_LABELS: Record<AccountsRangeKey, string> = {
  today: "Today",
  "7days": "Last 7 days",
  "30days": "Last 30 days",
  "90days": "Last 90 days",
  "6months": "Last 6 months",
  "1year": "Last 12 months",
  all: "All time",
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
    key === "today"
      ? todayKey
      : key === "all"
        ? "2000-01-01"
        : key === "7days"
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

async function fetchOrdersPageWithRetry(
  options: Parameters<typeof getOrdersPage>[0],
): Promise<Awaited<ReturnType<typeof getOrdersPage>>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < ORDER_PAGE_ATTEMPTS; attempt += 1) {
    try {
      return await getOrdersPage(options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function loadOrders(
  startDate: string,
  endDate: string,
): Promise<{
  orders: WooOrder[];
  truncated: boolean;
  failedPages: number;
  excludedOrders: AnomalousWooOrder[];
}> {
  // Cash events (paid/refunded/completed) can fall in the range for an order
  // created earlier, so load by modification and filter by event date.
  // Also widen to at least the last 12 months so the monthly trend is not
  // limited to a short range (range stats are still filtered by inRange).
  const twelveMonthsAgo = addDays(endDate, -365);
  const fetchStart = startDate < twelveMonthsAgo ? startDate : twelveMonthsAgo;
  const modifiedAfter = `${fetchStart}T00:00:00`;
  const first = await getOrdersPage({
    page: 1,
    perPage: PER_PAGE,
    status: "any",
    modifiedAfter,
  });

  const totalPages = Math.max(1, first.totalPages);
  const pageResults: Array<{
    page: number;
    result: Awaited<ReturnType<typeof getOrdersPage>> | null;
  }> = [];
  for (
    let startPage = 2;
    startPage <= totalPages;
    startPage += ORDER_FETCH_CONCURRENCY
  ) {
    const pageNumbers = Array.from(
      {
        length: Math.min(
          ORDER_FETCH_CONCURRENCY,
          totalPages - startPage + 1,
        ),
      },
      (_, index) => startPage + index,
    );
    const batch = await Promise.all(
      pageNumbers.map(async (page) => {
        try {
          const result = await fetchOrdersPageWithRetry({
            page,
            perPage: PER_PAGE,
            status: "any",
            modifiedAfter,
          });
          return { page, result };
        } catch {
          return { page, result: null };
        }
      }),
    );
    pageResults.push(...batch);
  }

  const orders = [
    ...first.orders,
    ...pageResults.flatMap((item) => item.result?.orders ?? []),
  ];
  const uniqueOrders = Array.from(
    new Map(orders.map((order) => [order.id, order])).values(),
  );
  const excludedOrders = uniqueOrders
    .map(anomalousWooOrderInfo)
    .filter((item): item is AnomalousWooOrder => item !== null);
  const failedPages = pageResults.filter((item) => item.result === null).length;

  return {
    orders: uniqueOrders.filter((order) => !isAnomalousWooOrder(order)),
    truncated: false,
    failedPages,
    excludedOrders,
  };
}

export async function syncPayoutDetailAndParcels(paymentId: string) {
  const detail = await getSteadfastPaymentDetail(paymentId);
  const cids = Array.from(
    new Set(detail.parcels.map((p) => p.consignmentId.trim()).filter(Boolean)),
  );
  const bookings = cids.length
    ? await prisma.courierBooking.findMany({
        where: { consignmentId: { in: cids } },
        select: { consignmentId: true, storeId: true },
      })
    : [];
  const storeByCid = new Map<string, number | null>();
  for (const b of bookings) {
    if (b.consignmentId) storeByCid.set(b.consignmentId.trim(), b.storeId);
  }

  const paidAtDate = detail.paidAt ? new Date(detail.paidAt) : null;
  const validPaidAt =
    paidAtDate && !Number.isNaN(paidAtDate.getTime()) ? paidAtDate : null;
  const invoices = Array.from(
    new Set(detail.parcels.map((p) => p.invoice).filter(Boolean)),
  );

  await prisma.payoutSync.upsert({
    where: { paymentId: detail.paymentId },
    update: {
      amountPaisa: toPaisa(detail.amount),
      dueBillsPaisa: toPaisa(detail.dueBills ?? 0),
      paidBillsPaisa: toPaisa(detail.paidBills ?? 0),
      chargesPaisa: toPaisa(detail.charges ?? 0),
      netTotalPaisa: toPaisa(detail.netTotal ?? 0),
      status: detail.status || null,
      method: detail.method || null,
      paidAt: validPaidAt,
      parcelCount: detail.parcels.length,
      invoices: JSON.stringify(invoices),
      detailSyncedAt: new Date(),
      syncedAt: new Date(),
    },
    create: {
      paymentId: detail.paymentId,
      amountPaisa: toPaisa(detail.amount),
      dueBillsPaisa: toPaisa(detail.dueBills ?? 0),
      paidBillsPaisa: toPaisa(detail.paidBills ?? 0),
      chargesPaisa: toPaisa(detail.charges ?? 0),
      netTotalPaisa: toPaisa(detail.netTotal ?? 0),
      status: detail.status || null,
      method: detail.method || null,
      paidAt: validPaidAt,
      parcelCount: detail.parcels.length,
      invoices: JSON.stringify(invoices),
      detailSyncedAt: new Date(),
    },
  });

  if (detail.parcels.length > 0) {
    await prisma.payoutParcel.createMany({
      data: detail.parcels
        .filter((p) => Boolean(p.consignmentId.trim()))
        .map((p) => {
          const cid = p.consignmentId.trim();
          const cDate = p.createdAt ? new Date(p.createdAt) : null;
          const uDate = p.updatedAt ? new Date(p.updatedAt) : null;
          return {
            paymentId: detail.paymentId,
            storeId: storeByCid.get(cid) ?? null,
            consignmentId: cid,
            invoice: p.invoice ?? "",
            trackingCode: p.trackingCode || null,
            recipientName: p.recipientName || null,
            recipientPhone: p.recipientPhone || null,
            codAmountPaisa: toPaisa(p.amount),
            status: (p.status || "").toLowerCase(),
            parcelCreatedAt: cDate && !Number.isNaN(cDate.getTime()) ? cDate : null,
            parcelUpdatedAt: uDate && !Number.isNaN(uDate.getTime()) ? uDate : null,
          };
        }),
      skipDuplicates: true,
    });
  }

  return detail;
}

export async function getPaymentDetail(
  paymentId: string,
  options: { isAdmin?: boolean } = {},
): Promise<AccountsPaymentDetail> {
  const timeZone = getStoreTimeZone();
  const storeId = await getCurrentStoreId();
  const storeRow = storeId
    ? await prisma.store
        .findUnique({ where: { id: storeId }, select: { name: true } })
        .catch(() => null)
    : null;
  const storeName = storeRow?.name || (storeId ? `Store #${storeId}` : "");

  // Ensure payment detail is saved once (never refetch already-synced paid payouts).
  let payoutRow = await prisma.payoutSync.findUnique({
    where: { paymentId: paymentId.trim() },
  });
  const alreadySyncedPaid =
    Boolean(payoutRow?.detailSyncedAt) &&
    String(payoutRow?.status ?? "").toLowerCase() === "paid";

  if (!alreadySyncedPaid && !payoutRow?.detailSyncedAt) {
    try {
      await syncPayoutDetailAndParcels(paymentId.trim());
      payoutRow = await prisma.payoutSync.findUnique({
        where: { paymentId: paymentId.trim() },
      });
    } catch {
      // Fall back to direct detail read below if DB sync fails.
    }
  }

  if (payoutRow?.detailSyncedAt) {
    const storeParcels = await prisma.payoutParcel.findMany({
      where: {
        paymentId: payoutRow.paymentId,
        ...(storeId ? { storeId } : {}),
      },
      orderBy: [{ parcelCreatedAt: "desc" }, { id: "asc" }],
    });
    const storeCodPaisa = storeParcels.reduce(
      (sum, p) => sum + p.codAmountPaisa,
      0,
    );
    return {
      id: payoutRow.paymentId,
      storeId,
      storeName,
      amount: fromPaisa(payoutRow.amountPaisa),
      dueBills: fromPaisa(payoutRow.dueBillsPaisa),
      paidBills: fromPaisa(payoutRow.paidBillsPaisa),
      charges: fromPaisa(payoutRow.chargesPaisa),
      netTotal: fromPaisa(payoutRow.netTotalPaisa),
      storeCod: fromPaisa(storeCodPaisa),
      storeParcelCount: storeParcels.length,
      method: payoutRow.method || "—",
      status: payoutRow.status || "—",
      dateLabel: payoutRow.paidAt
        ? formatDate(payoutRow.paidAt.toISOString(), timeZone)
        : "—",
      parcels: storeParcels.map((p) => ({
        consignmentId: p.consignmentId,
        invoice: p.invoice,
        trackingCode: p.trackingCode ?? "",
        amount: fromPaisa(p.codAmountPaisa),
        status: p.status || "—",
      })),
    };
  }

  // Fallback for brand-new unsynced payout: map parcels strictly by storeId.
  const detail = await getSteadfastPaymentDetail(paymentId);
  const cids = detail.parcels.map((p) => p.consignmentId.trim()).filter(Boolean);
  const owned = storeId && cids.length
    ? await prisma.courierBooking.findMany({
        where: { storeId, consignmentId: { in: cids } },
        select: { consignmentId: true },
      })
    : [];
  const ownedSet = new Set(
    owned.map((b) => (b.consignmentId ?? "").trim()).filter(Boolean),
  );
  const filteredParcels = storeId
    ? detail.parcels.filter((p) => ownedSet.has(p.consignmentId.trim()))
    : options.isAdmin
      ? detail.parcels
      : [];
  const storeCod = filteredParcels.reduce((sum, p) => sum + p.amount, 0);

  return {
    id: detail.paymentId,
    storeId,
    storeName,
    amount: detail.amount,
    dueBills: detail.dueBills,
    paidBills: detail.paidBills,
    charges: detail.charges,
    netTotal: detail.netTotal,
    storeCod,
    storeParcelCount: filteredParcels.length,
    method: detail.method || "—",
    status: detail.status || "—",
    dateLabel: detail.paidAt ? formatDate(detail.paidAt, timeZone) : "—",
    parcels: filteredParcels,
  };
}

let lastPayoutSyncAt = 0;
const PAYOUT_SYNC_INTERVAL_MS = 10 * 60 * 1000;

export async function syncPayouts(force = false): Promise<number> {
  // Page loads must stay fast: sync at most once every 10 minutes, fetch
  // pages in parallel batches and upsert in parallel chunks.
  if (!force && Date.now() - lastPayoutSyncAt < PAYOUT_SYNC_INTERVAL_MS) {
    return 0;
  }
  lastPayoutSyncAt = Date.now();

  const payments: Awaited<ReturnType<typeof getSteadfastPayments>> = [];
  for (let start = 1; start <= 100; start += 5) {
    const batch = await Promise.all(
      [0, 1, 2, 3, 4].map((offset) => getSteadfastPayments(start + offset)),
    );
    let done = false;
    for (const rows of batch) {
      payments.push(...rows);
      if (rows.length < 10) done = true;
    }
    if (done) break;
  }

  const rows = payments
    .map((payment) => {
      const paymentId = String(payment.payment_id ?? payment.id ?? "").trim();
      if (!paymentId) return null;
      const paidAtRaw = payment.paid_at || payment.created_at || payment.date;
      return {
        paymentId,
        amountPaisa: toPaisa(payment.amount ?? payment.paid_amount),
        dueBillsPaisa: toPaisa(payment.due_bills),
        paidBillsPaisa: toPaisa(payment.paid_bills),
        chargesPaisa: toPaisa(payment.charges),
        netTotalPaisa: toPaisa(payment.total),
        status: payment.status_label ?? payment.status ?? null,
        paidAt: paidAtRaw ? new Date(paidAtRaw) : null,
        method: payment.method ?? payment.payment_method ?? null,
        parcelCount: Number(payment.parcel_count ?? payment.parcels_count) || 0,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const known = await prisma.payoutSync.findMany({
    where: { paymentId: { in: rows.map((row) => row.paymentId) } },
    select: { paymentId: true, detailSyncedAt: true, status: true },
  });
  const knownById = new Map(known.map((row) => [row.paymentId, row]));
  const newRows = rows.filter((row) => !knownById.has(row.paymentId));

  for (let i = 0; i < rows.length; i += 20) {
    await Promise.all(
      rows.slice(i, i + 20).map((row) =>
        prisma.payoutSync.upsert({
          where: { paymentId: row.paymentId },
          update: {
            amountPaisa: row.amountPaisa,
            dueBillsPaisa: row.dueBillsPaisa,
            paidBillsPaisa: row.paidBillsPaisa,
            chargesPaisa: row.chargesPaisa,
            netTotalPaisa: row.netTotalPaisa,
            status: row.status,
            paidAt: row.paidAt,
            method: row.method,
            ...(row.parcelCount > 0 ? { parcelCount: row.parcelCount } : {}),
            syncedAt: new Date(),
          },
          create: { ...row, invoices: "[]" },
        }),
      ),
    );
  }

  // Map parcel rows for payouts whose detail has not been saved yet.
  // Paid payouts with detailSyncedAt are NEVER refetched.
  const unsynced = rows.filter((row) => {
    const existing = knownById.get(row.paymentId);
    const alreadySyncedPaid =
      Boolean(existing?.detailSyncedAt) &&
      String(existing?.status ?? "").toLowerCase() === "paid";
    return !alreadySyncedPaid && !existing?.detailSyncedAt;
  });

  for (const row of unsynced) {
    try {
      await syncPayoutDetailAndParcels(row.paymentId);
    } catch {
      // Retry on a future sync pass if a payout detail call fails.
    }
  }

  // Notify once per newly-seen payout (shared SteadFast account → admins).
  const { currencySymbol } = getCurrencyDisplay();
  for (const row of newRows) {
    await notifyEvent({
      storeId: null,
      type: "payout",
      title: "Payout received",
      message: `${currencySymbol}${fromPaisa(
        row.amountPaisa,
      )} · ${row.method || "—"} · ${row.paymentId}`,
      link: "/accounts/settlements",
      eventKey: `payout:${row.paymentId}`,
    });
  }

  return rows.length;
}

function refundSplit(order: {
  refunds?: Array<{
    total?: string | number;
    line_items?: Array<{
      product_id?: number;
      variation_id?: number;
      refund_total?: string | number;
      total?: string | number;
    }>;
  }>;
}): { total: number; byKey: Map<number, number> } {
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

export async function getAccountsData(
  rangeKey: AccountsRangeKey = "30days",
  paymentsPage = 1,
  options: { isAdmin?: boolean } = {},
): Promise<AccountsData> {
  const isAdmin = Boolean(options.isAdmin);
  const { currencySymbol } = getCurrencyDisplay();
  const storeId = await getCurrentStoreId();
  const storeRow = storeId
    ? await prisma.store
        .findUnique({ where: { id: storeId }, select: { name: true } })
        .catch(() => null)
    : null;
  const storeName = storeRow?.name || (storeId ? `Store #${storeId}` : "");
  const timeZone = getStoreTimeZone();
  const todayKey = dateKeyInTimeZone(timeZone);
  const range = resolveRange(rangeKey, todayKey);
  const warnings: string[] = [];

  // Never block the page on payout sync; profit reads the synced table and
  // the next load picks up anything this background sync adds.
  void syncPayouts().catch(() => undefined);


  const [
    ordersResult,
    productsResult,
    balanceResult,
    summaryResult,
    dbCostsResult,
    expensesResult,
  ] = await Promise.allSettled([
    loadOrders(range.startDate, range.endDate),
    getProducts(10),
    isAdmin ? getSteadfastBalance() : Promise.resolve(null),
    getStoreCourierSummary({
      storeId,
      startDate: range.startDate,
      endDate: range.endDate,
      timeZone,
    }),
    prisma.erpProductMeta.findMany({
      where: { ...(storeId ? { storeId } : {}) },
    }),
    prisma.expense.findMany({
      where: {
        ...(storeId ? { storeId } : {}),
        date: {
          gte: zonedDayRange(range.startDate).start,
          lte: zonedDayRange(range.endDate).end,
        },
      },
    }),
  ]);

  if (ordersResult.status === "rejected") {
    warnings.push("WooCommerce orders could not be loaded for profit.");
  }
  if (productsResult.status === "rejected") {
    warnings.push("WooCommerce product costs could not be loaded.");
  }
  if (isAdmin && balanceResult.status === "rejected") {
    warnings.push("SteadFast balance could not be loaded.");
  }
  if (summaryResult.status === "rejected") {
    warnings.push("Store courier summary could not be loaded.");
  }
  if (expensesResult.status === "rejected") {
    warnings.push("Expenses could not be loaded.");
  }

  const orderData =
    ordersResult.status === "fulfilled"
      ? ordersResult.value
      : {
          orders: [],
          truncated: false,
          failedPages: 0,
          excludedOrders: [] as AnomalousWooOrder[],
        };
  if (orderData.failedPages > 0) {
    warnings.push(
      `Some WooCommerce order pages could not be loaded (${orderData.failedPages}); profit may be understated.`,
    );
  }
  if (orderData.excludedOrders.length > 0) {
    warnings.push(formatAnomalousOrdersWarning(orderData.excludedOrders));
  }
  const products =
    productsResult.status === "fulfilled" ? productsResult.value.products : [];
  if (
    productsResult.status === "fulfilled" &&
    productsResult.value.failedPages > 0
  ) {
    warnings.push(
      `Some WooCommerce product pages could not be loaded (${productsResult.value.failedPages}); product costs may be incomplete.`,
    );
  }
  const balance =
    isAdmin && balanceResult.status === "fulfilled" ? balanceResult.value : null;
  const summary =
    summaryResult.status === "fulfilled" ? summaryResult.value : null;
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
  const inRange = (value?: string | null) =>
    Boolean(value) &&
    value!.slice(0, 10) >= range.startDate &&
    value!.slice(0, 10) <= range.endDate;

  // Monthly trend spans the fetched window (~12 months); range-filtered totals
  // below are guarded by inR so stats still match the selected range.
  const monthlyOrders = orderData.orders.filter(
    (order) => order.status === "completed",
  );

  for (const order of monthlyOrders) {
    const orderDate = order.date_completed ?? order.date_created;
    const inR = inRange(orderDate);
    const month = orderDate.slice(0, 7);
    const monthEntry = monthly.get(month) ?? {
      orders: 0,
      revenue: 0,
      costedRevenue: 0,
      cost: 0,
    };
    monthEntry.orders += 1;

    const refund = refundSplit(order);
    const allocatedRefund = [...refund.byKey.values()].reduce(
      (sum, value) => sum + value,
      0,
    );
    const unallocatedRefund = Math.max(0, refund.total - allocatedRefund);
    const lineTotal = (order.line_items ?? []).reduce(
      (sum, item) => sum + toNumber(item.total),
      0,
    );

    for (const item of order.line_items ?? []) {
      const quantity = toNumber(item.quantity);
      const grossRevenue = toNumber(item.total);
      const itemKey =
        Number(item.variation_id) > 0
          ? Number(item.variation_id)
          : Number(item.product_id);
      const allocated = refund.byKey.get(itemKey) ?? 0;
      const proportional =
        lineTotal > 0 ? unallocatedRefund * (grossRevenue / lineTotal) : 0;
      const itemRefund = Math.min(grossRevenue, allocated + proportional);
      const revenue = Math.max(0, grossRevenue - itemRefund);
      const product = productsById.get(item.product_id);
      const unitCost =
        (Number(item.variation_id) > 0
          ? dbCosts.get(Number(item.variation_id))
          : undefined) ??
        productCost(product) ??
        dbCosts.get(item.product_id) ??
        null;
      const known = unitCost !== null;
      const cost = known ? unitCost * quantity : 0;

      monthEntry.revenue += revenue;

      if (known) {
        monthEntry.costedRevenue += revenue;
        monthEntry.cost += cost;
      }

      if (!inR) continue;

      productRevenue += revenue;

      if (known) {
        costedRevenue += revenue;
        cogs += cost;
      }

      const rowKey = itemKey || item.product_id;
      const row = productRows.get(rowKey) ?? {
        productId: rowKey,
        name: item.name || product?.name || `Product #${rowKey}`,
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
      productRows.set(rowKey, row);
    }

    monthly.set(month, monthEntry);
  }

  let walletReceivedPaisa = 0;
  let refundsPaisa = 0;
  let deliveredCostPaisa = 0;
  let deliveredRevenuePaisa = 0;
  let deliveredCodPaisa = 0;
  let deliveredOrderCount = 0;

  // Cash loop also covers refunded/cancelled orders: their refunds (and any
  // wallet money actually received) must count, or profit stays overstated.
  const cashOrders = orderData.orders.filter((order) =>
    COUNTED_STATUSES.has(order.status) ||
    order.status === "refunded" ||
    order.status === "cancelled",
  );

  for (const order of cashOrders) {
    const refundedPaisa = (order.refunds ?? [])
      .filter((refund) => !refund?.date_created || inRange(refund.date_created))
      .reduce((sum, refund) => sum + Math.abs(toPaisa(refund?.total)), 0);
    const refundedTotalPaisa = (order.refunds ?? []).reduce(
      (sum, refund) => sum + Math.abs(toPaisa(refund?.total)),
      0,
    );
    const totalPaisa = toPaisa(order.total);
    const method = (order.payment_method ?? "").toLowerCase();
    const isCod = method === "cod" || method === "";
    const delivered = order.status === "completed";

    refundsPaisa += refundedPaisa;

    if (!isCod && inRange(order.date_paid)) {
      // Gross wallet money received; refunds are subtracted once below.
      walletReceivedPaisa += totalPaisa;
    }

    if (delivered && inRange(order.date_completed ?? order.date_created)) {
      deliveredOrderCount += 1;
      deliveredRevenuePaisa += Math.max(0, totalPaisa - refundedTotalPaisa);

      if (isCod) {
        deliveredCodPaisa += Math.max(0, totalPaisa - refundedTotalPaisa);
      }

      for (const item of order.line_items ?? []) {
        const quantity = toNumber(item.quantity);
        const product = productsById.get(item.product_id);
        const unitCost =
          (Number(item.variation_id) > 0
            ? dbCosts.get(Number(item.variation_id))
            : undefined) ??
          productCost(product) ??
          dbCosts.get(item.product_id) ??
          null;
        if (unitCost !== null) {
          deliveredCostPaisa += toPaisa(unitCost * quantity);
        }
      }
    }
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

  const revenue = fromPaisa(deliveredRevenuePaisa);
  const orders = deliveredOrderCount;
  const grossProfit = costedRevenue - cogs;
  const coverage = productRevenue > 0 ? costedRevenue / productRevenue : 0;
  const codInTransit = summary ? summary.codInTransit : 0;

  const notes = [
    "Revenue is delivered (completed) order total in range — COD/wallet, including delivery charge — minus refunds.",
    "Product revenue, COGS and the monthly graph use the same delivered-in-range orders; product revenue sums line items, so it excludes the delivery charge.",
    "Operating profit is store-scoped accrual: delivered revenue (net refunds) − delivered product cost − other expenses.",
    "Payouts received and parcel counts on Settlements are mapped per store via PayoutParcel consignment IDs.",
    "SteadFast balance is account-wide (admin only); payout charges are payment-level only (never estimated per parcel).",
  ];

  // Store-scoped payouts strictly from PayoutSync + PayoutParcel, paginated AFTER store filtering.
  const payoutDateWhere =
    range.key === "all"
      ? {}
      : {
          paidAt: {
            gte: zonedDayRange(range.startDate, timeZone).start,
            lte: zonedDayRange(range.endDate, timeZone).end,
          },
        };

  const payoutRows = await prisma.payoutSync
    .findMany({
      where: {
        ...payoutDateWhere,
        ...(storeId
          ? {
              parcels: {
                some: { storeId },
              },
            }
          : {}),
      },
      include: {
        parcels: {
          select: { storeId: true, codAmountPaisa: true },
        },
      },
      orderBy: [{ paidAt: "desc" }, { id: "desc" }],
    })
    .catch(() => {
      warnings.push("Synced payouts could not be loaded; payouts may be incomplete.");
      return [];
    });

  const mappedPayouts: AccountsPayout[] = payoutRows.map((row) => {
    const storeRows = storeId
      ? row.parcels.filter((p) => p.storeId === storeId)
      : row.parcels;
    const storeCodPaisa = storeRows.reduce((sum, p) => sum + p.codAmountPaisa, 0);
    const unmatched = isAdmin
      ? row.parcels.filter((p) => p.storeId === null).length
      : undefined;
    return {
      id: row.paymentId,
      amount: fromPaisa(row.amountPaisa),
      method: row.method || "—",
      parcels: row.parcelCount || row.parcels.length || null,
      storeParcels: storeRows.length,
      storeCod: fromPaisa(storeCodPaisa),
      ...(isAdmin ? { unmatchedParcels: unmatched } : {}),
      charges: fromPaisa(row.chargesPaisa),
      netTotal: fromPaisa(row.netTotalPaisa),
      dateLabel: row.paidAt
        ? formatDate(row.paidAt.toISOString(), timeZone)
        : "—",
    };
  });

  const PAYOUT_PAGE_SIZE = 10;
  const safePage = Math.max(1, paymentsPage);
  const payoutsCount = mappedPayouts.length;
  const payoutsTotalPages = Math.max(
    1,
    Math.ceil(payoutsCount / PAYOUT_PAGE_SIZE),
  );
  const clampedPage = Math.min(safePage, payoutsTotalPages);
  const payouts = mappedPayouts.slice(
    (clampedPage - 1) * PAYOUT_PAGE_SIZE,
    clampedPage * PAYOUT_PAGE_SIZE,
  );

  // Per-store payouts received = sum of this store's mapped COD inside settled payouts in range.
  const storePayoutReceivedPaisa = payoutRows.reduce((sum, row) => {
    const storeRows = storeId
      ? row.parcels.filter((p) => p.storeId === storeId)
      : row.parcels;
    return sum + storeRows.reduce((s, p) => s + p.codAmountPaisa, 0);
  }, 0);
  const payoutsTotal = fromPaisa(storePayoutReceivedPaisa);
  const otherExpensesPaisa = toPaisa(Math.max(0, expensesTotal - returnCharges));
  const operatingProfitPaisa =
    deliveredRevenuePaisa - deliveredCostPaisa - otherExpensesPaisa;
  const receivablePaisa =
    isAdmin && balance !== null
      ? toPaisa(Math.max(0, balance))
      : Math.max(0, deliveredCodPaisa - storePayoutReceivedPaisa);

  return {
    storeId,
    storeName,
    lastSyncedAt: summary?.lastSyncedAt ?? null,
    currencySymbol,
    range: {
      key: range.key,
      label: range.label,
      startDate: range.startDate,
      endDate: range.endDate,
    },
    revenue,
    orders,
    averageOrderValue: deliveredOrderCount > 0 ? revenue / deliveredOrderCount : 0,
    productRevenue,
    cogs,
    costedRevenue,
    grossProfit,
    expensesTotal,
    returnCharges,
    payoutReceived: payoutsTotal,
    receivable: fromPaisa(receivablePaisa),
    netProfit: fromPaisa(operatingProfitPaisa),
    coverage,
    monthly: monthlyRows,
    productRows: rows,
    missingCostProducts: rows.filter((row) => !row.costKnown).length,
    balance,
    codInTransit,
    payouts,
    payoutsTotal,
    payoutsCount,
    payoutsPage: clampedPage,
    payoutsTotalPages,
    payoutsTotalAmount: payoutsTotal,
    ordersScanned: orderData.orders.length,
    ordersTruncated: orderData.truncated,
    warnings,
    notes,
  };
}
