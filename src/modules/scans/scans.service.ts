import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { getSteadfastTrackingStatus } from "../../utils/steadfast";
import { getOrderById } from "../../utils/woocommerce";
import { restoreProductStocks } from "../products/products.service";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { getCurrentStoreId } from "../stores/stores.service";
import type { DashboardRangeKey } from "../../types";

const DHAKA = "+06:00";

function dhakaKey(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function rangeBounds(range: DashboardRangeKey): { start: Date; end: Date } {
  const today = dhakaKey(0);
  if (range === "today") {
    return {
      start: new Date(`${today}T00:00:00${DHAKA}`),
      end: new Date(`${today}T23:59:59.999${DHAKA}`),
    };
  }
  if (range === "yesterday") {
    const day = dhakaKey(-1);
    return {
      start: new Date(`${day}T00:00:00${DHAKA}`),
      end: new Date(`${day}T23:59:59.999${DHAKA}`),
    };
  }
  const days =
    range === "7days"
      ? 7
      : range === "30days"
        ? 30
        : range === "6months"
          ? 183
          : range === "1year"
            ? 365
            : 3650;
  const startKey = dhakaKey(-(days - 1));
  return {
    start: new Date(`${startKey}T00:00:00${DHAKA}`),
    end: new Date(`${today}T23:59:59.999${DHAKA}`),
  };
}

export interface ScanResultItem {
  productId: number | null;
  name: string;
  quantity: number;
}

export interface ScanResult {
  scanId: number;
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  orderId: number | null;
  scannedBy: string;
  device: string;
  scannedAt: string;
  returnStatus: string;
  parcelStatus: string;
  items: ScanResultItem[];
}

async function releaseScanClaim(scanId: number): Promise<void> {
  await prisma
    .$transaction([
      prisma.scanEventItem.deleteMany({ where: { scanId } }),
      prisma.scanEvent.deleteMany({ where: { id: scanId } }),
    ])
    .catch(() => undefined);
}

export async function scanParcel(input: {
  code: string;
  scannedBy?: string;
  device?: string;
}): Promise<ScanResult> {
  const code = input.code.trim();
  if (!code) throw createAppError("Scan a barcode first.", 422);

  const contextStoreId = await getCurrentStoreId();
  const claimFields = {
    id: true,
    storeId: true,
    consignmentId: true,
    trackingCode: true,
    invoice: true,
    orderId: true,
    lastStatus: true,
  } as const;

  let booking = await prisma.courierBooking
    .findFirst({
      where: {
        ...(contextStoreId ? { storeId: contextStoreId } : {}),
        OR: [
          { consignmentId: code },
          { trackingCode: code },
          { invoice: code },
        ],
      },
      orderBy: { updatedAt: "desc" },
      select: claimFields,
    })
    .catch(() => null);

  // SteadFast status is optional: an in-review parcel with a pending return
  // request may not resolve there yet, but the ERP booking still identifies it.
  let tracking: Awaited<
    ReturnType<typeof getSteadfastTrackingStatus>
  > | null = null;
  if (booking?.consignmentId) {
    try {
      tracking = await getSteadfastTrackingStatus("cid", booking.consignmentId);
    } catch {
      // Fall back to the local booking status.
    }
  } else if (booking) {
    const bookingLookups: Array<{ mode: "tracking" | "invoice"; value: string }> = [
      ...(booking.trackingCode
        ? [{ mode: "tracking" as const, value: booking.trackingCode }]
        : []),
      ...(booking.invoice
        ? [{ mode: "invoice" as const, value: booking.invoice }]
        : []),
    ];
    for (const lookup of bookingLookups) {
      try {
        tracking = await getSteadfastTrackingStatus(lookup.mode, lookup.value);
        if (tracking?.consignmentId) {
          tracking = await getSteadfastTrackingStatus(
            "cid",
            tracking.consignmentId,
          ).catch(() => tracking);
        }
        if (tracking) break;
      } catch {
        // Fall back to next lookup mode / local booking.
      }
    }
  } else {
    for (const mode of ["cid", "tracking", "invoice"] as const) {
      try {
        tracking = await getSteadfastTrackingStatus(mode, code);
        if (tracking) break;
      } catch {
        // Fall back to the next lookup mode.
      }
    }
  }

  if (!booking && tracking) {
    const trackingKeys = Array.from(
      new Set(
        [tracking.consignmentId, tracking.trackingCode, tracking.invoice]
          .map((value) => String(value ?? "").trim())
          .filter((value) => value && value !== code),
      ),
    );
    if (trackingKeys.length > 0) {
      booking = await prisma.courierBooking
        .findFirst({
          where: {
            ...(contextStoreId ? { storeId: contextStoreId } : {}),
            OR: trackingKeys.flatMap((value) => [
              { consignmentId: value },
              { trackingCode: value },
              { invoice: value },
            ]),
          },
          orderBy: { updatedAt: "desc" },
          select: claimFields,
        })
        .catch(() => null);
    }
  }

  if (!booking) {
    const otherStore = contextStoreId
      ? await prisma.courierBooking
          .findFirst({
            where: {
              storeId: { not: contextStoreId },
              OR: [
                { consignmentId: code },
                { trackingCode: code },
                { invoice: code },
              ],
            },
            select: { storeId: true },
          })
          .catch(() => null)
      : null;

    if (otherStore?.storeId) {
      throw createAppError(
        `This parcel belongs to another store (#${otherStore.storeId}). Switch to that store and scan again.`,
        409,
      );
    }
    if (!tracking) {
      throw createAppError("No parcel found for this barcode.", 404);
    }
    throw createAppError("No ERP order is linked to this parcel.", 404);
  }

  const consignmentId = (booking.consignmentId || tracking?.consignmentId || "").trim();
  const trackingCode = (booking.trackingCode || tracking?.trackingCode || "").trim();
  const invoice = (booking.invoice || tracking?.invoice || "").trim();
  const orderId = booking.orderId;
  if (!orderId) {
    throw createAppError("No ERP order is linked to this parcel.", 404);
  }

  const returnStatus = tracking?.returnStatus || "";
  const parcelStatus =
    tracking?.deliveryStatus || booking.lastStatus || "";

  const duplicate = await prisma.scanEvent.findFirst({
    where: {
      OR: [
        ...(consignmentId ? [{ consignmentId }] : []),
        ...(trackingCode ? [{ trackingCode }] : []),
      ],
    },
    select: { id: true },
  });
  if (duplicate) {
    throw createAppError(
      "This parcel was already scanned. Nothing was restocked.",
      409,
    );
  }

  const order = await getOrderById(orderId).catch(() => null);
  if (!order) {
    throw createAppError("Order could not be loaded from WooCommerce.", 404);
  }

  const orderNumber = invoice || order.number || String(orderId);
  const items = (order.line_items ?? [])
    .map((line) => ({
      productId: line.product_id,
      variationId: line.variation_id,
      name: line.name ?? `Product #${line.product_id}`,
      quantity: Number(line.quantity) || 0,
    }))
    .filter((line) => line.quantity > 0);

  const scannedBy = input.scannedBy?.trim() || "System";
  const device = input.device?.trim() || "Manual";
  const storeId = contextStoreId ?? booking.storeId ?? null;
  const dedupeKey = `${storeId ?? 0}:${
    consignmentId || trackingCode || orderNumber
  }`;

  let scan: { id: number; scannedAt: Date } | undefined;
  try {
    scan = await prisma.$transaction(async (tx) => {
      const created = await tx.scanEvent.create({
        data: {
          storeId,
          dedupeKey,
          consignmentId: consignmentId || null,
          trackingCode: trackingCode || null,
          invoice: orderNumber,
          orderId,
          scannedBy,
          device,
          returnStatus: returnStatus || null,
          parcelStatus: parcelStatus || null,
        },
      });
      if (items.length > 0) {
        await tx.scanEventItem.createMany({
          data: items.map((item) => ({
            scanId: created.id,
            productId: item.productId ?? null,
            name: item.name,
            quantity: item.quantity,
          })),
        });
      }
      return created;
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "P2002"
    ) {
      throw createAppError(
        "This parcel was already scanned. Nothing was restocked.",
        409,
      );
    }
    throw error;
  }

  if (!scan) {
    throw createAppError("Scan failed.", 500);
  }

  // Only the scan that won the unique claim restocks, using this parcel's exact
  // products and quantities. A failed Woo stock update must never look like
  // success: total failure releases the claim so staff can scan again, partial
  // failure keeps the claim (no double restock) and tells staff to fix manually.
  if (items.length > 0) {
    let result: Awaited<ReturnType<typeof restoreProductStocks>>;
    try {
      result = await restoreProductStocks(
        items.map((item) => ({
          productId: item.productId,
          variationId: item.variationId,
          quantity: item.quantity,
          orderNumber,
          orderId,
        })),
        { skipClaim: true },
      );
    } catch (error) {
      await releaseScanClaim(scan.id);
      throw createAppError(
        `Scan recorded but stock could not be restocked: ${
          error instanceof Error ? error.message : "WooCommerce update failed"
        }. Nothing was restocked — scan the parcel again to retry.`,
        502,
      );
    }
    if (result.failed > 0 && result.succeeded === 0) {
      await releaseScanClaim(scan.id);
      throw createAppError(
        `Scan recorded but stock could not be restocked: ${result.errors.join(" ")} Nothing was restocked — scan the parcel again to retry.`,
        502,
      );
    }
    if (result.failed > 0) {
      throw createAppError(
        `Parcel scanned and partly restocked (${result.succeeded} item(s) done, ${result.failed} failed: ${result.errors.join(" ")}). Do not scan again — fix the failed item(s) manually.`,
        502,
      );
    }
  }

  await recordOrderTimeline({
    orderId,
    type: "tracking",
    actor: scannedBy,
    message: `Courier status: ${
      returnStatus || parcelStatus || "updated"
    } (scanned via ${device}).`,
  });

  return {
    scanId: scan.id,
    consignmentId,
    trackingCode,
    invoice: orderNumber,
    orderId,
    scannedBy,
    device,
    scannedAt: scan.scannedAt.toISOString(),
    returnStatus,
    parcelStatus,
    items,
  };
}

export interface ScanHistoryRow {
  id: number;
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  orderId: number | null;
  scannedBy: string;
  device: string;
  returnStatus: string;
  parcelStatus: string;
  scannedAt: string;
  items: ScanResultItem[];
}

export async function listScanHistory(input: {
  q?: string;
  range?: DashboardRangeKey;
  page?: number;
  perPage?: number;
}) {
  const perPage = Math.min(Math.max(input.perPage ?? 20, 1), 50);
  const page = Math.max(input.page ?? 1, 1);
  const range = input.range ?? "today";
  const { start, end } = rangeBounds(range);

  const storeId = await getCurrentStoreId();
  const events = await prisma.scanEvent.findMany({
    where: {
      scannedAt: { gte: start, lte: end },
      ...(storeId ? { storeId } : {}),
    },
    orderBy: { scannedAt: "desc" },
    take: 1000,
  });

  const scanIds = events.map((event) => event.id);
  const itemRows = scanIds.length
    ? await prisma.scanEventItem.findMany({
        where: { scanId: { in: scanIds } },
      })
    : [];
  const itemsByScan = new Map<number, ScanResultItem[]>();
  for (const item of itemRows) {
    const list = itemsByScan.get(item.scanId) ?? [];
    list.push({
      productId: item.productId,
      name: item.name,
      quantity: item.quantity,
    });
    itemsByScan.set(item.scanId, list);
  }

  const q = (input.q ?? "").trim().toLowerCase();
  const seen = new Set<string>();
  for (const event of events) {
    for (const key of [event.consignmentId, event.trackingCode, event.invoice]) {
      if (key) seen.add(key);
    }
  }

  // Keep older received logs visible in the same history (no product lines).
  const oldLogs = await prisma.receivedLog
    .findMany({
      where: {
        receivedAt: { gte: start, lte: end },
        ...(storeId ? { storeId } : {}),
      },
      orderBy: { receivedAt: "desc" },
      take: 1000,
    })
    .catch(() => []);

  const legacyRows: ScanHistoryRow[] = oldLogs
    .filter((log) => {
      const keys = [log.consignmentId, log.trackingCode, log.invoice].filter(
        Boolean,
      ) as string[];
      return !keys.some((key) => seen.has(key));
    })
    .map((log) => ({
      id: -log.id,
      consignmentId: log.consignmentId ?? "",
      trackingCode: log.trackingCode ?? "",
      invoice: log.invoice ?? "",
      orderId: log.orderId,
      scannedBy: log.scannedBy ?? "System",
      device: "Manual",
      returnStatus: log.stockRestored ? "restocked" : "",
      parcelStatus: "received",
      scannedAt: log.receivedAt.toISOString(),
      items: [],
    }));

  let rows: ScanHistoryRow[] = [...events.map((event) => ({
    id: event.id,
    consignmentId: event.consignmentId ?? "",
    trackingCode: event.trackingCode ?? "",
    invoice: event.invoice ?? "",
    orderId: event.orderId,
    scannedBy: event.scannedBy ?? "System",
    device: event.device ?? "",
    returnStatus: event.returnStatus ?? "",
    parcelStatus: event.parcelStatus ?? "",
    scannedAt: event.scannedAt.toISOString(),
    items: itemsByScan.get(event.id) ?? [],
  })), ...legacyRows].sort(
    (a, b) =>
      new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime(),
  );

  if (q) {
    rows = rows.filter((row) =>
      [
        row.invoice,
        row.trackingCode,
        row.consignmentId,
        ...row.items.map((item) => item.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const paged = rows.slice((page - 1) * perPage, page * perPage);

  return {
    rows: paged,
    page,
    perPage,
    totalPages,
    totalResults: total,
    filters: { q: input.q ?? "", range },
  };
}

