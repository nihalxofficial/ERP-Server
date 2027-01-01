import { getCurrencyDisplay, getStoreTimeZone } from "../../config/env";
import { prisma } from "../../prisma";
import {
  getSteadfastBalance,
  getSteadfastPaymentDetail,
  getSteadfastPayments,
} from "../../utils/steadfast";
import { getStoreCourierSummary } from "../courier/courier-summary.service";
import { getOrdersPage, getProducts } from "../../utils/woocommerce";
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
  ProductProfitRow,
  SteadfastPaymentItem,
  WooOrder,
  WooProduct,
} from "../../types";

const PER_PAGE = 100;
const MAX_ORDER_PAGES = 10;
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

async function loadOrders(
  startDate: string,
  endDate: string,
): Promise<{ orders: WooOrder[]; truncated: boolean; failedPages: number }> {
  // Cash events (paid/refunded/completed) can fall in the range for an order
  // created earlier, so load by modification and filter by event date.
  // Also widen to at least the last 12 months so the monthly trend is not
  // limited to a short range (range stats are still filtered by inRange).
  const twelveMonthsAgo = addDays(endDate, -365);
  const fetchStart = startDate < twelveMonthsAgo ? startDate : twelveMonthsAgo;
  const first = await getOrdersPage({
    page: 1,
    perPage: PER_PAGE,
    status: "any",
    modifiedAfter: `${fetchStart}T00:00:00`,
  });

  const totalPages = Math.min(first.totalPages, MAX_ORDER_PAGES);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, totalPages - 1) }, (_, index) =>
      getOrdersPage({
        page: index + 2,
        perPage: PER_PAGE,
        status: "any",
        modifiedAfter: `${fetchStart}T00:00:00`,
      }).catch(() => null),
    ),
  );

  const orders = [
    ...first.orders,
    ...rest.flatMap((result) => result?.orders ?? []),
  ];
  const truncated = first.total > MAX_ORDER_PAGES * PER_PAGE;
  const failedPages = rest.filter((result) => result === null).length;

  return { orders, truncated, failedPages };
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
): Promise<AccountsData> {
  const { currencySymbol } = getCurrencyDisplay();
  const storeId = await getCurrentStoreId();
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
    paymentsResult,
    summaryResult,
    dbCostsResult,
    expensesResult,
  ] = await Promise.allSettled([
    loadOrders(range.startDate, range.endDate),
    getProducts(10),
    getSteadfastBalance(),
    getSteadfastPayments(paymentsPage),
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
  if (balanceResult.status === "rejected") {
    warnings.push("SteadFast balance could not be loaded.");
  }
  if (paymentsResult.status === "rejected") {
    warnings.push("SteadFast payouts could not be loaded.");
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
      : { orders: [], truncated: false, failedPages: 0 };
  if (orderData.failedPages > 0) {
    warnings.push(
      `Some WooCommerce order pages could not be loaded (${orderData.failedPages}); profit may be understated.`,
    );
  }
  if (orderData.truncated) {
    warnings.push(
      `Only the newest ${MAX_ORDER_PAGES * PER_PAGE} orders were loaded; older orders are excluded, so profit may be understated. Use a shorter range.`,
    );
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
    balanceResult.status === "fulfilled" ? balanceResult.value : null;
  const payments =
    paymentsResult.status === "fulfilled" ? paymentsResult.value : [];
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
  const payouts = mapPayouts(
    payments.filter((payment) =>
      inRange(
        String(payment.paid_at ?? payment.created_at ?? payment.date ?? "").slice(
          0,
          10,
        ),
      ),
    ),
    timeZone,
  );

  const notes = [
    "Revenue is delivered (completed) order total in range — COD/wallet, including delivery charge — minus refunds.",
    "Product revenue, COGS and the monthly graph use the same delivered-in-range orders; product revenue sums line items, so it excludes the delivery charge.",
    "Profit is cash-basis over the same range: SteadFast payouts received + wallet money received − refunds given − delivered product cost − other expenses. Couriers/COD fees are already inside the net payout.",
    "Returned orders exclude product cost; the return charge is already inside the net payout.",
    "Receivable is the current SteadFast balance owed to you (net of courier charges), not profit.",
  ];

  const payoutRows = await prisma.payoutSync
    .findMany({
      where: {
        paidAt: {
          gte: zonedDayRange(range.startDate).start,
          lte: zonedDayRange(range.endDate).end,
        },
      },
    })
    .catch(() => {
      warnings.push("Synced payouts could not be loaded; profit may be incomplete.");
      return [];
    });
  const payoutReceivedPaisa = payoutRows.reduce(
    (sum, row) => sum + row.amountPaisa,
    0,
  );
  const payoutsTotal = fromPaisa(payoutReceivedPaisa);
  const otherExpensesPaisa = toPaisa(Math.max(0, expensesTotal - returnCharges));
  // Store-pure operating profit (accrual). Shared SteadFast payouts and courier
  // fees are intentionally excluded; they are shown as "All stores".
  const operatingProfitPaisa =
    deliveredRevenuePaisa - deliveredCostPaisa - otherExpensesPaisa;
  // Receivable is what SteadFast currently owes (get_balance, already net of
  // courier charges), not delivered COD minus net payout, which would count
  // the courier charge itself as money still due.
  const receivablePaisa =
    balance !== null
      ? toPaisa(Math.max(0, balance))
      : Math.max(0, deliveredCodPaisa - payoutReceivedPaisa);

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
    averageOrderValue: deliveredOrderCount > 0 ? revenue / deliveredOrderCount : 0,
    productRevenue,
    cogs,
    costedRevenue,
    grossProfit,
    expensesTotal,
    returnCharges,
    payoutReceived: fromPaisa(payoutReceivedPaisa),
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
    ordersScanned: orderData.orders.length,
    ordersTruncated: orderData.truncated,
    warnings,
    notes,
  };
}
