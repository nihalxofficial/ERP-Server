import type { SteadfastConfig } from "../config/env";
import { createAppError } from "../middlewares/errorHandler";
import { resolveSteadfastConfig } from "../modules/stores/stores.service";
import { serverFetch } from "./http";
import type {
  SteadfastParcelList,
  SteadfastParcelStateKey,
  SteadfastParcelStates,
  SteadfastPaymentDetail,
  SteadfastPaymentItem,
  SteadfastPaymentParcel,
  SteadfastPoliceStationOption,
  SteadfastReturnRequestDetail,
  SteadfastReturnRequestItem,
  SteadfastReturnRequestParcel,
  SteadfastStats,
  SteadfastTrackingResult,
  SteadfastTrackingStep,
} from "../types";

function headers(config: SteadfastConfig): HeadersInit {
  return {
    "Api-Key": config.apiKey,
    "Secret-Key": config.secretKey,
    Accept: "application/json",
  };
}

function writeHeaders(config: SteadfastConfig): HeadersInit {
  return { ...headers(config), "Content-Type": "application/json" };
}

export async function steadfastWrite<T>(
  path: string,
  data: unknown,
): Promise<T> {
  const config = await resolveSteadfastConfig();
  return serverFetch<T>(`${baseUrl(config)}${path}`, {
    method: "POST",
    headers: writeHeaders(config),
    body: JSON.stringify(data),
  });
}

function baseUrl(config: SteadfastConfig): string {
  return config.baseUrl;
}

// GET /get_balance
export async function getSteadfastBalance(): Promise<number> {
  const config = await resolveSteadfastConfig();
  const data = await serverFetch<{ status: number; current_balance: number }>(
    `${baseUrl(config)}/get_balance`,
    { headers: headers(config) },
  );

  return Number(data.current_balance) || 0;
}

// GET /police_stations - pickup address police stations
export async function getSteadfastPoliceStations(): Promise<
  SteadfastPoliceStationOption[]
> {
  const config = await resolveSteadfastConfig();
  const data = await serverFetch<{
    status?: string;
    data?: Array<{
      name?: string;
      policestations?: Array<{
        id?: number;
        name?: string;
        status?: number;
        search_tags?: string | null;
      }>;
    }>;
  }>(`${baseUrl(config)}/police_stations`, { headers: headers(config) });

  const districts = Array.isArray(data.data) ? data.data : [];
  const byId = new Map<number, SteadfastPoliceStationOption>();

  for (const district of districts) {
    const districtName = String(district.name ?? "").trim();

    for (const station of district.policestations ?? []) {
      const id = Number(station.id);
      const name = String(station.name ?? "").trim();
      const status = Number(station.status ?? 1);
      if (!Number.isFinite(id) || id <= 0 || !name || status !== 1) continue;
      if (/test/i.test(name)) continue;
      if (byId.has(id)) continue;

      byId.set(id, {
        id,
        name,
        district: districtName,
        searchTags: String(station.search_tags ?? "").trim(),
      });
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) =>
      a.district.localeCompare(b.district) || a.name.localeCompare(b.name),
  );
}

// GET /parcel_states - live current counts
export async function getSteadfastParcelStates(): Promise<SteadfastParcelStates> {
  const config = await resolveSteadfastConfig();
  const data = await serverFetch<{
    status: number;
    states: SteadfastParcelStates;
  }>(`${baseUrl(config)}/parcel_states`, { headers: headers(config) });

  const states = data.states;

  return {
    in_review: {
      count: Number(states.in_review?.count) || 0,
      cod_amount: Number(states.in_review?.cod_amount) || 0,
    },
    delivery_processing: {
      count: Number(states.delivery_processing?.count) || 0,
      cod_amount: Number(states.delivery_processing?.cod_amount) || 0,
    },
    cod_processing: {
      count: Number(states.cod_processing?.count) || 0,
      cod_amount: Number(states.cod_processing?.cod_amount) || 0,
    },
    return_requests: {
      count: Number(states.return_requests?.count) || 0,
    },
  };
}

// GET /stats?from=YYYY-MM-DD&to=YYYY-MM-DD - outcomes for a date range
export async function getSteadfastStats(
  from: string,
  to: string,
): Promise<SteadfastStats> {
  const config = await resolveSteadfastConfig();
  const query = new URLSearchParams({ from, to });

  return serverFetch<SteadfastStats>(
    `${baseUrl(config)}/stats?${query.toString()}`,
    { headers: headers(config) },
  );
}

// GET /parcel_states/{state}?page=N - live list, newest first
export async function getSteadfastParcelsByState(
  state: SteadfastParcelStateKey,
  page = 1,
): Promise<SteadfastParcelList> {
  const config = await resolveSteadfastConfig();
  const query = new URLSearchParams({ page: String(page) });

  return serverFetch<SteadfastParcelList>(
    `${baseUrl(config)}/parcel_states/${state}?${query.toString()}`,
    { headers: headers(config) },
  );
}

// GET /payments - latest payouts (ten per page)
export async function getSteadfastPayments(
  page = 1,
): Promise<SteadfastPaymentItem[]> {
  const config = await resolveSteadfastConfig();
  const query = new URLSearchParams({
    page: String(page),
    sort: "desc",
  });
  const data = await serverFetch<{
    status: number;
    payments: SteadfastPaymentItem[];
  }>(`${baseUrl(config)}/payments?${query.toString()}`, {
    headers: headers(config),
  });

  return Array.isArray(data.payments) ? data.payments : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstArray(...values: unknown[]): unknown[] {
  for (const value of values) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function asString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function asNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

// GET /payments/{payment_id} - one payout with every parcel it settled
export async function getSteadfastPaymentDetail(
  paymentId: string,
): Promise<SteadfastPaymentDetail> {
  const cleanId = paymentId.trim();
  const numericId = cleanId.replace(/\D/g, "");
  if (!cleanId || !numericId) {
    throw createAppError("Payment ID is invalid.", 422);
  }

  const config = await resolveSteadfastConfig();
  const data = await serverFetch<Record<string, unknown>>(
    `${baseUrl(config)}/payments/${encodeURIComponent(cleanId)}`,
    { headers: headers(config) },
  );

  const root = asRecord(data) ?? {};
  const nested = asRecord(root.data);
  const nestedPayment = asRecord(nested?.payment);
  const payment =
    asRecord(root.payment) ?? nestedPayment ?? nested ?? root;
  const parcelsRaw = firstArray(
    payment.parcels,
    payment.consignments,
    nested?.parcels,
    nested?.consignments,
    root.parcels,
    root.consignments,
  );

  const parcels: SteadfastPaymentParcel[] = parcelsRaw
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      consignmentId: asString(
        item.consignment_id ??
          item.consignmentId ??
          item.cid ??
          item.id,
      ),
      invoice: asString(
        item.invoice ?? item.merchant_invoice ?? item.order_invoice,
      ),
      trackingCode: asString(item.tracking_code ?? item.trackingCode),
      recipientName: asString(item.recipient_name ?? item.name) || undefined,
      recipientPhone: asString(item.recipient_phone ?? item.phone) || undefined,
      amount: asNumber(
        item.cod_amount ??
          item.amount ??
          item.paid_amount ??
          item.collected_amount,
      ),
      status: asString(
        item.status ?? item.delivery_status ?? item.payment_status,
      ),
      createdAt: asString(item.created_at) || undefined,
      updatedAt: asString(item.updated_at) || undefined,
    }));

  // Real SteadFast /payments/{id} exposes payment-level charges/due_bills/paid_bills/total only.
  return {
    paymentId: asString(payment.payment_id ?? payment.id) || cleanId,
    amount: asNumber(
      payment.amount ?? payment.paid_amount ?? payment.total_amount,
    ),
    dueBills: asNumber(payment.due_bills),
    paidBills: asNumber(payment.paid_bills),
    charges: asNumber(payment.charges),
    netTotal: asNumber(payment.total ?? payment.net_total),
    method: asString(
      payment.method ?? payment.payment_method ?? payment.payout_method,
    ),
    status: asString(
      payment.status_label ?? payment.status ?? payment.payment_status,
    ),
    paidAt: asString(
      payment.paid_at ?? payment.created_at ?? payment.date ?? payment.payment_date,
    ),
    parcels,
  };
}

// POST /create_order - book one parcel.

// GET /fraud_check/score/{phone} - customer delivery & cancellation history
// POST /create_order/bulk-order/extended - book up to 500 parcels

export function splitTrackingStatus(raw: string): {
  deliveryStatus: string;
  returnStatus?: string;
} {
  const returnFromDelivery = /_return_/i.test(raw);
  const deliveryStatus = returnFromDelivery
    ? raw.startsWith("cancelled_return_")
      ? "cancelled"
      : raw.startsWith("partial_delivered_return_")
        ? "partial_delivered"
        : raw
    : raw;

  return {
    deliveryStatus: deliveryStatus || "unknown",
    ...(returnFromDelivery ? { returnStatus: raw } : {}),
  };
}

// GET /status_with_return_status_by_cid/{id} | /status_by_invoice/{invoice} | /status_by_trackingcode/{code}
export async function getSteadfastTrackingStatus(
  mode: "cid" | "invoice" | "tracking",
  query: string,
  fallbackInvoice?: string,
): Promise<SteadfastTrackingResult> {
  const config = await resolveSteadfastConfig();
  const encoded = encodeURIComponent(query.trim());
  const path =
    mode === "cid"
      ? `/status_with_return_status_by_cid/${encoded}`
      : mode === "invoice"
        ? `/status_by_invoice/${encoded}`
        : `/status_by_trackingcode/${encoded}`;

  let data: Record<string, unknown>;
  try {
    data = await serverFetch<Record<string, unknown>>(
      `${baseUrl(config)}${path}`,
      { headers: headers(config) },
    );
  } catch (error) {
    const label =
      mode === "cid"
        ? "Consignment ID"
        : mode === "invoice"
          ? "Invoice / Order #"
          : "Tracking Code";
    const msg = error instanceof Error ? error.message : "";
    if (/404|401|400|not found|invalid|unauthorized/i.test(msg)) {
      throw createAppError(
        `No parcel found for ${label} "${query.trim()}". Please check the value and try again.`,
        404,
      );
    }
    throw createAppError(
      msg || `Unable to look up ${label} "${query.trim()}" on SteadFast.`,
      502,
    );
  }

  const invoiceForSteps =
    mode === "invoice"
      ? query.trim()
      : String(data.invoice ?? fallbackInvoice ?? "").trim();

  let steps: SteadfastTrackingStep[] = [];
  let latestStepConsignmentId = "";
  let latestStepAt = Number.NEGATIVE_INFINITY;
  if (invoiceForSteps) {
    try {
      const timeline = await serverFetch<{
        tracking?: Array<{
          consignment_id?: string | number;
          tracking_type?: string;
          text?: string;
          created_at?: string;
        }>;
        data?: Array<{ text?: string; created_at?: string; consignment_id?: string | number }>;
        trackings?: Array<{ text?: string; created_at?: string; consignment_id?: string | number }>;
      }>(
        `${baseUrl(config)}/trackings_by_invoice/${encodeURIComponent(invoiceForSteps)}`,
        { headers: headers(config) },
      );
      const list = timeline.tracking ?? timeline.data ?? timeline.trackings ?? [];
      steps = list.map((item) => {
        const created = item.created_at ?? "";
        const consignment = item.consignment_id ? String(item.consignment_id).trim() : "";
        if (consignment) {
          const createdTime = new Date(created).getTime();
          const comparableTime = Number.isFinite(createdTime)
            ? createdTime
            : Number.NEGATIVE_INFINITY;
          if (!latestStepConsignmentId || comparableTime >= latestStepAt) {
            latestStepConsignmentId = consignment;
            latestStepAt = comparableTime;
          }
        }
        return {
          text: item.text ?? "",
          createdAt: created,
        };
      });
    } catch {
      steps = [];
    }
  }

  const rawDeliveryStatus = String(data.delivery_status ?? "unknown");
  const split = splitTrackingStatus(rawDeliveryStatus);
  const returnStatus = split.returnStatus
    ? split.returnStatus
    : data.return_status
      ? String(data.return_status)
      : undefined;

  const rawInvoice = data.invoice ? String(data.invoice) : "";
  return {
    query: query.trim(),
    mode,
    deliveryStatus: split.deliveryStatus,
    returnStatus,
    consignmentId: data.consignment_id
      ? String(data.consignment_id)
      : latestStepConsignmentId || undefined,
    trackingCode: data.tracking_code
      ? String(data.tracking_code)
      : data.trackingCode
        ? String(data.trackingCode)
        : undefined,
    invoice:
      rawInvoice ||
      (mode === "invoice" ? query.trim() : fallbackInvoice?.trim()) ||
      undefined,
    steps,
  };
}

// GET /get_return_requests?page=N
export async function getSteadfastReturnRequests(
  page = 1,
): Promise<SteadfastReturnRequestItem[]> {
  const config = await resolveSteadfastConfig();
  const data = await serverFetch<{
    data?: Array<{
      id?: number;
      consignment_id?: string | number;
      invoice?: string | number;
      tracking_code?: string;
      reason?: string;
      status?: string;
      created_at?: string;
      updated_at?: string;
    }>;
  }>(`${baseUrl(config)}/get_return_requests?page=${page}`, {
    headers: headers(config),
  });

  return (data.data ?? []).map((item) => ({
    id: Number(item.id) || 0,
    consignmentId: String(item.consignment_id ?? ""),
    invoice: item.invoice ? String(item.invoice) : undefined,
    trackingCode: item.tracking_code ? String(item.tracking_code) : undefined,
    reason: item.reason ?? "-",
    status: item.status ?? "pending",
    createdAt: item.created_at ?? "",
    updatedAt: item.updated_at ? String(item.updated_at) : undefined,
  }));
}

// GET /get_return_request/{id} - one return request with its parcel
export async function getSteadfastReturnRequestDetail(
  id: number | string,
): Promise<SteadfastReturnRequestDetail> {
  const numericId = String(id).replace(/\D/g, "");
  if (!numericId) {
    throw createAppError("Return request ID is invalid.", 422);
  }

  const config = await resolveSteadfastConfig();
  const data = await serverFetch<Record<string, unknown>>(
    `${baseUrl(config)}/get_return_request/${numericId}`,
    { headers: headers(config) },
  );

  const root = asRecord(data) ?? {};
  const nested = asRecord(root.data);
  const nestedRequest = asRecord(nested?.return_request);
  const record =
    asRecord(root.return_request) ?? nestedRequest ?? nested ?? root;
  const parcelRecord =
    asRecord(record.parcel) ??
    asRecord(record.consignment) ??
    asRecord(record.order) ??
    asRecord(record.parcel_data) ??
    asRecord(record.consignment_data) ??
    record;

  const parcel: SteadfastReturnRequestParcel = {
    consignmentId: asString(
      parcelRecord.consignment_id ?? record.consignment_id,
    ),
    invoice: asString(parcelRecord.invoice ?? record.invoice),
    trackingCode: asString(
      parcelRecord.tracking_code ?? record.tracking_code,
    ),
    recipientName: asString(
      parcelRecord.recipient_name ??
        parcelRecord.customer_name ??
        parcelRecord.name,
    ),
    recipientPhone: asString(
      parcelRecord.recipient_phone ?? parcelRecord.phone,
    ),
    recipientAddress: asString(
      parcelRecord.recipient_address ?? parcelRecord.address,
    ),
    codAmount: asNumber(parcelRecord.cod_amount ?? parcelRecord.cod),
    deliveryStatus: asString(
      parcelRecord.delivery_status ?? record.delivery_status,
    ),
    returnStatus: asString(
      parcelRecord.return_status ?? record.return_status,
    ),
  };

  return {
    id: Number(record.id ?? numericId) || Number(numericId),
    consignmentId: asString(
      record.consignment_id ?? parcel.consignmentId,
    ),
    invoice: asString(record.invoice ?? parcel.invoice),
    trackingCode: asString(
      record.tracking_code ?? parcel.trackingCode,
    ),
    reason: asString(record.reason),
    status: asString(record.status) || "pending",
    createdAt: asString(record.created_at),
    updatedAt: asString(record.updated_at),
    parcel,
  };
}


