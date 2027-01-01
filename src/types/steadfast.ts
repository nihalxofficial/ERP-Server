import type { DashboardRangeKey, MetricSource, MetricTone } from "./index";

export interface SteadfastMetric {
  label: string;
  value: number | null;
  subtitle?: string;
  note: string;
  tone: MetricTone;
}

export interface SteadfastParcelState {
  state: string;
  label: string;
  count: number;
  codAmount: number;
}

export interface SteadfastRecentParcel {
  consignmentId: string;
  invoice: string;
  recipientName: string;
  codAmount: number;
  status: string;
  createdAt: string;
  createdAtLabel: string;
}

export interface SteadfastPaymentRow {
  id: string;
  amount: number;
  method: string;
  parcels: number | null;
  date: string;
  dateLabel: string;
}

export interface SteadfastPaymentParcel {
  consignmentId: string;
  invoice: string;
  trackingCode: string;
  recipientName?: string;
  recipientPhone?: string;
  amount: number;
  status: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SteadfastPaymentDetail {
  paymentId: string;
  amount: number;
  dueBills?: number;
  paidBills?: number;
  charges?: number;
  netTotal?: number;
  method: string;
  status: string;
  paidAt: string;
  parcels: SteadfastPaymentParcel[];
}

export interface DeliveryRatioMetric {
  label:
    | "Delivery Success Rate"
    | "Cancel Ratio"
    | "Partial Delivery Rate";
  percentage: number | null;
  tone: "emerald" | "rose" | "amber";
  source: MetricSource;
  note: string;
}

export interface CourierTrendPoint {
  label: string;
  delivered: number;
  cancelled: number;
  partial: number;
}

export type SteadfastParcelStateKey =
  | "in_review"
  | "delivery_processing"
  | "cod_processing"
  | "return_requests";

interface SteadfastParcelStateCount {
  count: number;
  cod_amount: number;
}

export interface SteadfastParcelStates {
  in_review: SteadfastParcelStateCount;
  delivery_processing: SteadfastParcelStateCount;
  cod_processing: SteadfastParcelStateCount;
  return_requests: { count: number };
}

interface SteadfastOutcome {
  count: number;
  cod_amount: number;
  share: number;
}

export interface SteadfastStats {
  status: number;
  from: string;
  to: string;
  total: { count: number; cod_amount: number };
  success_rate: number;
  cancel_rate: number;
  delivered: SteadfastOutcome;
  partial: SteadfastOutcome;
  cancelled: SteadfastOutcome;
  pending: SteadfastOutcome;
  approval: SteadfastOutcome;
}

export interface SteadfastParcelItem {
  consignment_id?: string | number;
  tracking_code?: string;
  invoice?: string;
  recipient_name?: string;
  recipient_phone?: string;
  recipient_address?: string;
  recipient_email?: string | null;
  alternative_phone?: string | null;
  item_description?: string | null;
  total_lot?: number | string | null;
  exchange?: number | string | null;
  cod_amount?: string | number;
  delivery_status?: string;
  status?: string;
  created_at?: string;
  updated_at?: string;
  request_id?: number | string;
  reason_id?: number | string;
  reason?: string;
  note?: string;
  requested_at?: string;
  consignment?: SteadfastParcelItem;
}

export interface SteadfastParcelList {
  status: number;
  state: string;
  data: SteadfastParcelItem[];
  meta: {
    total: number;
    per_page: number;
    current_page: number;
    last_page: number;
    sort: string;
  };
}

export interface SteadfastCreateOrderInput {
  invoice: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: number;
  note?: string;
  itemDescription?: string;
  orderId?: number;
  originalInvoice?: string;
  force?: boolean;
}

export interface SteadfastCreateOrderResult {
  consignmentId: string;
  trackingCode: string;
  status: string;
}

export interface SteadfastPaymentItem {
  id?: string | number;
  payment_id?: string | number;
  amount?: string | number;
  paid_amount?: string | number;
  due_bills?: string | number;
  paid_bills?: string | number;
  charges?: string | number;
  total?: string | number;
  status?: string;
  status_label?: string;
  method?: string;
  payment_method?: string;
  paid_at?: string;
  created_at?: string;
  date?: string;
  parcel_count?: number;
  parcels_count?: number;
}

export type CourierStateFilter =
  | "all"
  | "in_review"
  | "delivery_processing"
  | "cod_processing"
  | "return_requests"
  | "pending"
  | "delivered"
  | "cancelled"
  | "hold"
  | "exceptional"
  | "manual_link";

export type CourierSourceFilter = "all" | "external" | "internal";

export interface CourierBookingRow {
  id?: number;
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  orderId: number | null;
  matchedOrderId?: number | null;
  isExternal?: boolean;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: number;
  status: string;
  stateLabel: string;
  createdAt: string;
  webhookStatus?: string;
  note?: string;
  returnReason?: string;
  returnNote?: string;
  requestedAt?: string;
  productName: string;
  size: string;
  codKnown?: boolean;
  items?: Array<{ name: string; size: string; quantity: number }>;
}

export interface CourierBookingsPageData {
  balance: number | null;
  states: SteadfastParcelStates;
  bookings: CourierBookingRow[];
  filter: CourierStateFilter;
  source: CourierSourceFilter;
  range: DashboardRangeKey;
  search?: string;
  sort?: string;
  page: number;
  totalPages: number;
  totalResults: number;
  currencySymbol: string;
  warnings: string[];
}

export interface SteadfastTrackingStep {
  text: string;
  createdAt: string;
}

export interface SteadfastTrackingResult {
  query: string;
  mode: "cid" | "invoice" | "tracking";
  deliveryStatus: string;
  returnStatus?: string;
  consignmentId?: string;
  trackingCode?: string;
  invoice?: string;
  steps: SteadfastTrackingStep[];
}

export interface SteadfastReturnRequestItem {
  id: number;
  consignmentId: string;
  invoice?: string;
  trackingCode?: string;
  orderId?: number | null;
  reason: string;
  status: string;
  createdAt: string;
  updatedAt?: string;
}

export interface SteadfastReturnRequestParcel {
  consignmentId: string;
  invoice: string;
  trackingCode: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: number;
  deliveryStatus: string;
  returnStatus: string;
}

export interface SteadfastReturnRequestDetail {
  id: number;
  consignmentId: string;
  invoice: string;
  trackingCode: string;
  orderId?: number | null;
  reason: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  parcel: SteadfastReturnRequestParcel;
}

export interface SteadfastReturnRequestInput {
  consignmentId?: string;
  invoice?: string;
  trackingCode?: string;
  reason?: string;
}

export interface SteadfastPickupRequestInput {
  address: string;
  policeStationId: number;
  contactNumber: string;
  estimQty?: number;
  addressId?: number;
  note?: string;
}

export interface SteadfastPoliceStationOption {
  id: number;
  name: string;
  district: string;
  searchTags?: string;
}

export interface SteadfastPickupRequestResult {
  status: string;
  message: string;
  pickupId?: number;
  createdAt?: string;
  estimQty?: number;
  note?: string;
}

export interface UnbookedWooOrder {
  id: number;
  number: string;
  customerName: string;
  phone: string;
  address: string;
  codAmount: number;
  dateCreated: string;
  isDuplicate?: boolean;
  duplicateCount?: number;
}
