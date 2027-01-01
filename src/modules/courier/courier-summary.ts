import type {
  SteadfastParcelStates,
  SteadfastStats,
} from "../../types";
import {
  COURIER_BUCKET_KEYS,
  COURIER_BUCKET_LABELS,
  classifyBookingState,
  isApprovalPending,
  isPartialDeliveredStatus,
  type CourierBucketKey,
} from "./courier-status";

export interface SummaryBookingInput {
  id: number;
  storeId: number | null;
  orderId: number | null;
  invoice: string;
  consignmentId: string | null;
  trackingCode: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  codAmount: number | null;
  status: string;
  lastStatus: string | null;
  returnReason: string | null;
  requestedAt: Date | null;
  lastSyncedAt: Date | null;
  createdAt: Date;
}

export interface CourierStateSummary {
  key: CourierBucketKey;
  label: string;
  count: number;
  codAmount: number;
}

export interface CourierSeriesPoint {
  key: string;
  label: string;
  total: number;
  codAmount: number;
  delivered: number;
  partial: number;
  cancelled: number;
  pending: number;
}

export interface CourierLatestParcel {
  id: number;
  state: CourierBucketKey;
  stateLabel: string;
  invoice: string;
  consignmentId: string;
  trackingCode: string;
  recipientName: string;
  recipientPhone: string;
  codAmount: number;
  status: string;
  orderId: number | null;
  createdAt: string;
}

export interface StoreCourierSummary {
  storeId: number | null;
  dateBasis: "booking_date";
  lastSyncedAt: string | null;
  total: number;
  totalCod: number;
  delivered: number;
  partial: number;
  cancelled: number;
  pending: number;
  approval: number;
  returnRequests: number;
  inReview: number;
  deliveryProcessing: number;
  codProcessing: number;
  hold: number;
  exceptional: number;
  manualLink: number;
  codInTransit: number;
  resolved: number;
  successRate: number;
  cancelRate: number;
  byState: Record<CourierBucketKey, CourierStateSummary>;
  stateRows: CourierStateSummary[];
  stats: SteadfastStats;
  parcelStates: SteadfastParcelStates;
  dailySeries: CourierSeriesPoint[];
  monthlySeries: CourierSeriesPoint[];
  latestParcels: CourierLatestParcel[];
}

function dhakaDateKey(date: Date, timeZone = "Asia/Dhaka"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function monthLabel(key: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key}-01T00:00:00.000Z`));
}

function dayLabel(key: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key}T00:00:00.000Z`));
}

export function aggregateCourierBookings(
  bookings: SummaryBookingInput[],
  options: {
    storeId: number | null;
    startDate?: string;
    endDate?: string;
    timeZone?: string;
    latestLimit?: number;
  },
): StoreCourierSummary {
  const timeZone = options.timeZone || "Asia/Dhaka";
  const latestLimit = options.latestLimit ?? 12;

  const byState = Object.fromEntries(
    COURIER_BUCKET_KEYS.map((key) => [
      key,
      { key, label: COURIER_BUCKET_LABELS[key], count: 0, codAmount: 0 },
    ]),
  ) as Record<CourierBucketKey, CourierStateSummary>;

  let total = 0;
  let totalCod = 0;
  let delivered = 0;
  let deliveredCod = 0;
  let partial = 0;
  let partialCod = 0;
  let cancelled = 0;
  let cancelledCod = 0;
  let pending = 0;
  let pendingCod = 0;
  let approval = 0;
  let approvalCod = 0;
  let lastSyncedMs = 0;

  const dailyMap = new Map<string, CourierSeriesPoint>();
  const monthlyMap = new Map<string, CourierSeriesPoint>();

  for (const row of bookings) {
    const cod = Math.max(0, Number(row.codAmount) || 0);
    const { bucket, isPending } = classifyBookingState(row);
    const normalizedStatus = (row.lastStatus ?? "").trim().toLowerCase();
    const isPartial = isPartialDeliveredStatus(normalizedStatus);
    const isApproval = isApprovalPending(normalizedStatus);

    total += 1;
    totalCod += cod;
    byState[bucket].count += 1;
    byState[bucket].codAmount += cod;

    if (row.lastSyncedAt) {
      const ms = row.lastSyncedAt.getTime();
      if (ms > lastSyncedMs) lastSyncedMs = ms;
    }

    if (bucket === "delivered") {
      delivered += 1;
      deliveredCod += cod;
    } else if (bucket === "cancelled") {
      cancelled += 1;
      cancelledCod += cod;
    }
    if (isPartial) {
      partial += 1;
      partialCod += cod;
    }
    if (isPending || bucket === "in_review") {
      pending += 1;
      pendingCod += cod;
    }
    if (isApproval) {
      approval += 1;
      approvalCod += cod;
    }

    const dayKey = dhakaDateKey(row.createdAt, timeZone);
    const monthKey = dayKey.slice(0, 7);

    const dayPoint = dailyMap.get(dayKey) ?? {
      key: dayKey,
      label: dayLabel(dayKey),
      total: 0,
      codAmount: 0,
      delivered: 0,
      partial: 0,
      cancelled: 0,
      pending: 0,
    };
    dayPoint.total += 1;
    dayPoint.codAmount += cod;
    if (bucket === "delivered") dayPoint.delivered += 1;
    if (isPartial) dayPoint.partial += 1;
    if (bucket === "cancelled") dayPoint.cancelled += 1;
    if (isPending || bucket === "in_review") dayPoint.pending += 1;
    dailyMap.set(dayKey, dayPoint);

    const monthPoint = monthlyMap.get(monthKey) ?? {
      key: monthKey,
      label: monthLabel(monthKey),
      total: 0,
      codAmount: 0,
      delivered: 0,
      partial: 0,
      cancelled: 0,
      pending: 0,
    };
    monthPoint.total += 1;
    monthPoint.codAmount += cod;
    if (bucket === "delivered") monthPoint.delivered += 1;
    if (isPartial) monthPoint.partial += 1;
    if (bucket === "cancelled") monthPoint.cancelled += 1;
    if (isPending || bucket === "in_review") monthPoint.pending += 1;
    monthlyMap.set(monthKey, monthPoint);
  }

  const resolved = delivered + partial + cancelled;
  const successRate =
    resolved > 0 ? Math.round((delivered / resolved) * 1000) / 10 : 0;
  const cancelRate =
    resolved > 0 ? Math.round((cancelled / resolved) * 1000) / 10 : 0;

  const codInTransit =
    byState.in_review.codAmount +
    byState.delivery_processing.codAmount +
    byState.cod_processing.codAmount +
    byState.hold.codAmount +
    byState.exceptional.codAmount;

  const shareOf = (count: number) =>
    total > 0 ? Math.round((count / total) * 1000) / 10 : 0;

  const stats: SteadfastStats = {
    status: 200,
    from: options.startDate ?? "",
    to: options.endDate ?? "",
    total: { count: total, cod_amount: totalCod },
    success_rate: successRate,
    cancel_rate: cancelRate,
    pending: { count: pending, cod_amount: pendingCod, share: shareOf(pending) },
    delivered: { count: delivered, cod_amount: deliveredCod, share: shareOf(delivered) },
    partial: { count: partial, cod_amount: partialCod, share: shareOf(partial) },
    cancelled: { count: cancelled, cod_amount: cancelledCod, share: shareOf(cancelled) },
    approval: { count: approval, cod_amount: approvalCod, share: shareOf(approval) },
  };

  const parcelStates: SteadfastParcelStates = {
    in_review: {
      count: byState.in_review.count,
      cod_amount: byState.in_review.codAmount,
    },
    delivery_processing: {
      count: byState.delivery_processing.count,
      cod_amount: byState.delivery_processing.codAmount,
    },
    cod_processing: {
      count: byState.cod_processing.count,
      cod_amount: byState.cod_processing.codAmount,
    },
    return_requests: {
      count: byState.return_requests.count,
    },
  };

  const latestParcels: CourierLatestParcel[] = [...bookings]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, latestLimit)
    .map((row) => {
      const { bucket } = classifyBookingState(row);
      return {
        id: row.id,
        state: bucket,
        stateLabel: COURIER_BUCKET_LABELS[bucket],
        invoice: row.invoice,
        consignmentId: row.consignmentId ?? "",
        trackingCode: row.trackingCode ?? "",
        recipientName: row.recipientName ?? "—",
        recipientPhone: row.recipientPhone ?? "",
        codAmount: Math.max(0, Number(row.codAmount) || 0),
        status: (row.lastStatus || row.status || "in_review").toLowerCase(),
        orderId: row.orderId,
        createdAt: row.createdAt.toISOString(),
      };
    });

  return {
    storeId: options.storeId,
    dateBasis: "booking_date",
    lastSyncedAt: lastSyncedMs > 0 ? new Date(lastSyncedMs).toISOString() : null,
    total,
    totalCod,
    delivered,
    partial,
    cancelled,
    pending,
    approval,
    returnRequests: byState.return_requests.count,
    inReview: byState.in_review.count,
    deliveryProcessing: byState.delivery_processing.count,
    codProcessing: byState.cod_processing.count,
    hold: byState.hold.count,
    exceptional: byState.exceptional.count,
    manualLink: byState.manual_link.count,
    codInTransit,
    resolved,
    successRate,
    cancelRate,
    byState,
    stateRows: COURIER_BUCKET_KEYS.map((key) => byState[key]),
    stats,
    parcelStates,
    dailySeries: [...dailyMap.values()].sort((a, b) => a.key.localeCompare(b.key)),
    monthlySeries: [...monthlyMap.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    ),
    latestParcels,
  };
}
