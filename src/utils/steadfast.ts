import { getSteadfastConfig, type SteadfastConfig } from "../config/env";
import { serverFetch } from "./http";
import type {
  SteadfastParcelList,
  SteadfastParcelStateKey,
  SteadfastParcelStates,
  SteadfastPaymentItem,
  SteadfastReturnRequestItem,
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
  const config = getSteadfastConfig();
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
  const config = getSteadfastConfig();
  const data = await serverFetch<{ status: number; current_balance: number }>(
    `${baseUrl(config)}/get_balance`,
    { headers: headers(config) },
  );

  return Number(data.current_balance) || 0;
}

// GET /parcel_states - live current counts
export async function getSteadfastParcelStates(): Promise<SteadfastParcelStates> {
  const config = getSteadfastConfig();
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
  const config = getSteadfastConfig();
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
  const config = getSteadfastConfig();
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
  const config = getSteadfastConfig();
  const query = new URLSearchParams({ page: String(page) });
  const data = await serverFetch<{
    status: number;
    payments: SteadfastPaymentItem[];
  }>(`${baseUrl(config)}/payments?${query.toString()}`, {
    headers: headers(config),
  });

  return Array.isArray(data.payments) ? data.payments : [];
}

// POST /create_order - book one parcel.

// GET /fraud_check/score/{phone} - customer delivery & cancellation history
export async function getSteadfastFraudScore(phone: string): Promise<{
  deliveryRatio: number | null;
  cancellationRatio: number | null;
  totalReports: number;
  volumeBand?: string;
} | null> {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10) {
    return null;
  }

  try {
    const config = getSteadfastConfig();
    const data = await serverFetch<{
      delivery_ratio?: number | null;
      cancellation_ratio?: number | null;
      total_reports?: number;
      volume_band?: string;
    }>(`${baseUrl(config)}/fraud_check/score/${encodeURIComponent(digits)}`, {
      headers: headers(config),
    });

    return {
      deliveryRatio:
        typeof data.delivery_ratio === "number" ? data.delivery_ratio : null,
      cancellationRatio:
        typeof data.cancellation_ratio === "number"
          ? data.cancellation_ratio
          : null,
      totalReports: Number(data.total_reports) || 0,
      volumeBand: data.volume_band,
    };
  } catch {
    return null;
  }
}

// POST /create_order/bulk-order/extended - book up to 500 parcels

// GET /status_with_return_status_by_cid/{id} | /status_by_invoice/{invoice} | /status_by_trackingcode/{code}
export async function getSteadfastTrackingStatus(
  mode: "cid" | "invoice" | "tracking",
  query: string,
): Promise<SteadfastTrackingResult> {
  const config = getSteadfastConfig();
  const encoded = encodeURIComponent(query.trim());
  const path =
    mode === "cid"
      ? `/status_with_return_status_by_cid/${encoded}`
      : mode === "invoice"
        ? `/status_by_invoice/${encoded}`
        : `/status_by_trackingcode/${encoded}`;

  const data = await serverFetch<Record<string, unknown>>(
    `${baseUrl(config)}${path}`,
    { headers: headers(config) },
  );

  let steps: SteadfastTrackingStep[] = [];
  if (mode === "invoice") {
    try {
      const timeline = await serverFetch<{
        data?: Array<{ text?: string; created_at?: string }>;
        trackings?: Array<{ text?: string; created_at?: string }>;
      }>(`${baseUrl(config)}/trackings_by_invoice/${encoded}`, {
        headers: headers(config),
      });
      const list = timeline.data ?? timeline.trackings ?? [];
      steps = list.map((item) => ({
        text: item.text ?? "",
        createdAt: item.created_at ?? "",
      }));
    } catch {
      steps = [];
    }
  }

  return {
    query: query.trim(),
    mode,
    deliveryStatus: String(data.delivery_status ?? "unknown"),
    returnStatus: data.return_status ? String(data.return_status) : undefined,
    consignmentId: data.consignment_id
      ? String(data.consignment_id)
      : undefined,
    trackingCode: data.tracking_code ? String(data.tracking_code) : undefined,
    invoice: data.invoice ? String(data.invoice) : undefined,
    steps,
  };
}

// GET /get_return_requests?page=N
export async function getSteadfastReturnRequests(
  page = 1,
): Promise<SteadfastReturnRequestItem[]> {
  const config = getSteadfastConfig();
  const data = await serverFetch<{
    data?: Array<{
      id?: number;
      consignment_id?: string | number;
      reason?: string;
      status?: string;
      created_at?: string;
    }>;
  }>(`${baseUrl(config)}/get_return_requests?page=${page}`, {
    headers: headers(config),
  });

  return (data.data ?? []).map((item) => ({
    id: Number(item.id) || 0,
    consignmentId: String(item.consignment_id ?? ""),
    reason: item.reason ?? "-",
    status: item.status ?? "pending",
    createdAt: item.created_at ?? "",
  }));
}


