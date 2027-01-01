export interface InvoiceConflictRecord {
  id: number;
  storeId: number | null;
  invoice: string;
  orderId: number | null;
  consignmentId: string | null;
  status: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface InvoiceConflictResult {
  code: "INVOICE_IN_PROGRESS" | "INVOICE_DUPLICATE";
  message: string;
  field: "invoice";
  invoice: string;
}

const IN_PROGRESS_WINDOW_MS = 2 * 60 * 1000;
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function formatShortDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  // Use Asia/Dhaka date components (UTC+6) consistently across environments.
  const dhaka = new Date(date.getTime() + 6 * 60 * 60 * 1000);
  const day = dhaka.getUTCDate();
  const month = SHORT_MONTHS[dhaka.getUTCMonth()] ?? "";
  return month ? `${day} ${month}` : "";
}

export function normalizeInvoiceKey(invoice: string): string {
  return invoice.trim().toLowerCase();
}

export function isInvoiceBookingInProgress(
  record: Pick<InvoiceConflictRecord, "status" | "updatedAt">,
  nowMs = Date.now(),
): boolean {
  if (record.status !== "pending") return false;
  const updated =
    record.updatedAt instanceof Date
      ? record.updatedAt.getTime()
      : new Date(record.updatedAt).getTime();
  if (!Number.isFinite(updated)) return true;
  return nowMs - updated < IN_PROGRESS_WINDOW_MS;
}

export function isSteadfastDuplicateInvoiceError(message: string): boolean {
  const text = (message ?? "").trim();
  if (!text) return false;
  return (
    /invoice.*already.*taken/i.test(text) ||
    /already.*taken.*invoice/i.test(text) ||
    /duplicate.*invoice/i.test(text) ||
    /invoice.*already.*used/i.test(text) ||
    /already.*used.*invoice/i.test(text) ||
    /invoice.*already.*exists/i.test(text) ||
    /already.*exists.*invoice/i.test(text)
  );
}

export function formatSteadfastPanelDuplicateMessage(invoice: string): string {
  return `Steadfast already has invoice ${invoice.trim()}. It may have been booked from the Steadfast panel.`;
}

export function buildAutoBookInvoice(
  storeId: number,
  orderNumberOrId: string | number,
): string {
  const ref = String(orderNumberOrId ?? "").trim();
  return `S${storeId}-${ref}`;
}

export function formatInvoiceConflict(params: {
  invoice: string;
  existing: InvoiceConflictRecord;
  currentStoreId: number;
  storeNameById: ReadonlyMap<number, string>;
  accessibleStoreIds: ReadonlySet<number>;
  isAdmin?: boolean;
  nowMs?: number;
}): InvoiceConflictResult {
  const invoice = params.invoice.trim();
  const { existing, currentStoreId, storeNameById, accessibleStoreIds } =
    params;

  if (isInvoiceBookingInProgress(existing, params.nowMs)) {
    return {
      code: "INVOICE_IN_PROGRESS",
      message: `Invoice ${invoice} is being booked right now.`,
      field: "invoice",
      invoice,
    };
  }

  const recordStoreId = existing.storeId ?? 0;

  if (recordStoreId === currentStoreId) {
    const details: string[] = [];
    if (existing.orderId) details.push(`Order #${existing.orderId}`);
    if (existing.consignmentId) details.push(`CID ${existing.consignmentId}`);
    const dateLabel = formatShortDate(existing.createdAt);
    if (dateLabel) details.push(dateLabel);
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    return {
      code: "INVOICE_DUPLICATE",
      message: `Invoice ${invoice} is already used in this store${suffix}. Enter a different invoice.`,
      field: "invoice",
      invoice,
    };
  }

  const canAccess =
    Boolean(params.isAdmin) ||
    (recordStoreId > 0 && accessibleStoreIds.has(recordStoreId));

  if (canAccess) {
    const storeName =
      storeNameById.get(recordStoreId)?.trim() || `Store ${recordStoreId}`;
    const details: string[] = [];
    if (existing.orderId) details.push(`Order #${existing.orderId}`);
    if (existing.consignmentId) details.push(`CID ${existing.consignmentId}`);
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    return {
      code: "INVOICE_DUPLICATE",
      message: `Invoice ${invoice} is already used in store ${storeName}${suffix}. Enter a different invoice.`,
      field: "invoice",
      invoice,
    };
  }

  // Strictly redact store name, order ID, CID, and date for inaccessible stores.
  return {
    code: "INVOICE_DUPLICATE",
    message: `Invoice ${invoice} is already used in another store. Enter a different invoice.`,
    field: "invoice",
    invoice,
  };
}
