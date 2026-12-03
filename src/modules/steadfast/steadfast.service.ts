export {
  getSteadfastBalance,
  getSteadfastParcelStates,
  getSteadfastStats,
  getSteadfastParcelsByState,
  getSteadfastPayments,
  getSteadfastFraudScore,
  getSteadfastTrackingStatus,
  getSteadfastReturnRequests,
} from "../../utils/steadfast";
import { updateOrderMeta } from "../woocommerce/woocommerce.service";
import { steadfastWrite } from "../../utils/steadfast";
import { getOrderById } from "../../utils/woocommerce";
import {
  getSteadfastStatus,
  isSteadfastAutoBookEnabled,
} from "../../config/env";
import type {
  SteadfastCreateOrderInput,
  SteadfastCreateOrderResult,
  SteadfastPickupRequestInput,
  SteadfastReturnRequestInput,
  SteadfastReturnRequestItem,
  WooOrder,
  WooOrderMeta,
} from "../../types";

export async function createSteadfastOrder(
  input: SteadfastCreateOrderInput,
): Promise<SteadfastCreateOrderResult> {
  const data = await steadfastWrite<Record<string, unknown>>("/create_order", {
    invoice: input.invoice,
    recipient_name: input.recipientName,
    recipient_phone: input.recipientPhone,
    recipient_address: input.recipientAddress,
    cod_amount: input.codAmount,
    note: input.note ?? "",
  });

  const consignment = (data.consignment ?? data.data ?? data) as Record<
    string,
    unknown
  >;
  const consignmentId = String(
    consignment.consignment_id ?? consignment.consignmentId ?? "",
  );
  const trackingCode = String(
    consignment.tracking_code ?? consignment.trackingCode ?? "",
  );
  const status = String(consignment.status ?? "in_review");

  if (!consignmentId) {
    const message =
      typeof data.message === "string" ? data.message : "No consignment returned";
    throw new Error(`SteadFast booking failed: ${message}`);
  }

  return { consignmentId, trackingCode, status };
}

export async function createSteadfastBulkOrders(
  items: SteadfastCreateOrderInput[],
): Promise<{
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    invoice: string;
    status: string;
    consignmentId?: string;
    trackingCode?: string;
    error?: string;
  }>;
}> {
  const payload = items.map((item) => ({
    invoice: item.invoice,
    recipient_name: item.recipientName,
    recipient_phone: item.recipientPhone,
    recipient_address: item.recipientAddress,
    cod_amount: item.codAmount,
    note: item.note ?? "",
  }));

  const data = await steadfastWrite<
    Array<Record<string, unknown>> | { data?: Array<Record<string, unknown>> }
  >("/create_order/bulk-order/extended", { data: payload });

  const rows = Array.isArray(data) ? data : (data.data ?? []);
  const results = rows.map((row) => {
    const ok = String(row.status ?? "") === "success";
    return {
      invoice: String(row.invoice ?? ""),
      status: ok ? "success" : "error",
      consignmentId: row.consignment_id ? String(row.consignment_id) : undefined,
      trackingCode: row.tracking_code ? String(row.tracking_code) : undefined,
      error: ok
        ? undefined
        : String(row.error ?? row.message ?? "Booking failed"),
    };
  });

  return {
    total: results.length,
    succeeded: results.filter((item) => item.status === "success").length,
    failed: results.filter((item) => item.status !== "success").length,
    results,
  };
}

export async function createSteadfastReturnRequest(
  input: SteadfastReturnRequestInput,
): Promise<SteadfastReturnRequestItem> {
  const payload: Record<string, string> = {};

  if (input.consignmentId?.trim()) {
    payload.consignment_id = input.consignmentId.trim();
  } else if (input.invoice?.trim()) {
    payload.invoice = input.invoice.trim();
  } else if (input.trackingCode?.trim()) {
    payload.tracking_code = input.trackingCode.trim();
  }
  if (input.reason?.trim()) payload.reason = input.reason.trim();

  const data = await steadfastWrite<Record<string, unknown>>(
    "/create_return_request",
    payload,
  );

  return {
    id: Number(data.id) || 0,
    consignmentId: String(data.consignment_id ?? payload.consignment_id ?? ""),
    reason: String(data.reason ?? payload.reason ?? "â€”"),
    status: String(data.status ?? "pending"),
    createdAt: String(data.created_at ?? new Date().toISOString()),
  };
}

export async function createSteadfastPickupRequest(
  input: SteadfastPickupRequestInput,
): Promise<{ status: string; message: string }> {
  const data = await steadfastWrite<Record<string, unknown>>(
    "/create_pickup_request",
    {
      address: input.address.trim(),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    },
  );

  return {
    status: String(data.status ?? "success"),
    message: String(data.message ?? "Pickup request submitted."),
  };
}

const CONSIGNMENT_META = "_steadfast_consignment_id";
const TRACKING_META = "_steadfast_tracking_code";
const STATUS_META = "_steadfast_status";

export interface SteadfastBookingResult {
  booked: boolean;
  consignmentId?: string;
  reason?: string;
}

function metaValue(order: WooOrder, key: string): string {
  const entry = (order.meta_data ?? []).find(
    (item: WooOrderMeta) => item.key === key,
  );

  return entry && entry.value !== undefined && entry.value !== null
    ? String(entry.value)
    : "";
}

function customerName(order: WooOrder): string {
  const billing = order.billing ?? order.shipping;
  const name = [billing?.first_name, billing?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();

  return name || billing?.company || "Customer";
}

function customerAddress(order: WooOrder): string {
  const billing = order.billing ?? order.shipping;

  return [
    billing?.address_1,
    billing?.address_2,
    billing?.city,
    billing?.state,
    billing?.postcode,
    billing?.country,
  ]
    .filter(Boolean)
    .join(", ");
}

// Books a confirmed WooCommerce order on SteadFast and writes the
// consignment back to order meta to prevent duplicate bookings.
export async function bookSteadfastForOrder(
  orderOrId: WooOrder | number,
): Promise<SteadfastBookingResult> {
  if (!isSteadfastAutoBookEnabled()) {
    return { booked: false, reason: "Auto-book is disabled." };
  }

  if (!getSteadfastStatus().configured) {
    return { booked: false, reason: "SteadFast is not configured." };
  }

  const order =
    typeof orderOrId === "number"
      ? await getOrderById(orderOrId)
      : orderOrId;

  if (metaValue(order, CONSIGNMENT_META)) {
    return { booked: false, reason: "Order is already booked." };
  }

  const billing = order.billing ?? order.shipping;
  const phone = billing?.phone ?? "";
  const address = customerAddress(order);

  if (!phone || !address) {
    return {
      booked: false,
      reason: "Order is missing a phone number or address.",
    };
  }

  const total = Number(order.total) || 0;
  const paymentMethod = (order.payment_method ?? "").toLowerCase();
  const codAmount = paymentMethod && paymentMethod !== "cod" ? 0 : total;

  const booking = await createSteadfastOrder({
    invoice: order.number ?? String(order.id),
    recipientName: customerName(order),
    recipientPhone: phone,
    recipientAddress: address,
    codAmount,
    note: (order.customer_note ?? "").slice(0, 480),
  });

  try {
    await updateOrderMeta(order.id, [
      { key: CONSIGNMENT_META, value: booking.consignmentId },
      { key: TRACKING_META, value: booking.trackingCode },
      { key: STATUS_META, value: booking.status },
    ]);
  } catch (error) {
    throw new Error(
      `Booked consignment ${booking.consignmentId}, but could not save it to the order: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return { booked: true, consignmentId: booking.consignmentId };
}