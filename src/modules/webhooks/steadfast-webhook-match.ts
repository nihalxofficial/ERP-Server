export interface WebhookBookingCandidate {
  id: number;
  orderId: number | null;
  storeId: number | null;
  consignmentId: string | null;
  trackingCode: string | null;
  invoice: string;
}

export interface WebhookMatchResult {
  booking: WebhookBookingCandidate | null;
  matchedBy: "consignmentId" | "trackingCode" | "invoice" | "none";
  ambiguousInvoice: boolean;
}

export async function matchSteadfastWebhookBooking(params: {
  consignmentId: string;
  trackingCode: string;
  invoice: string;
  findByConsignmentId: (cid: string) => Promise<WebhookBookingCandidate[]>;
  findByTrackingCode: (code: string) => Promise<WebhookBookingCandidate[]>;
  findByInvoice: (invoice: string) => Promise<WebhookBookingCandidate[]>;
}): Promise<WebhookMatchResult> {
  const cid = params.consignmentId.trim();
  const tracking = params.trackingCode.trim();
  const invoice = params.invoice.trim();

  // 1. Match by consignment ID first.
  if (cid) {
    const matches = await params.findByConsignmentId(cid);
    if (matches.length === 1) {
      return { booking: matches[0], matchedBy: "consignmentId", ambiguousInvoice: false };
    }
    if (matches.length > 1) {
      return { booking: null, matchedBy: "none", ambiguousInvoice: false };
    }
  }

  // 2. Match by tracking code if unique.
  if (tracking) {
    const matches = await params.findByTrackingCode(tracking);
    if (matches.length === 1) {
      return { booking: matches[0], matchedBy: "trackingCode", ambiguousInvoice: false };
    }
    if (matches.length > 1) {
      return { booking: null, matchedBy: "none", ambiguousInvoice: false };
    }
  }

  // 3. Match by invoice ONLY if exactly ONE booking has it.
  if (invoice) {
    const matches = await params.findByInvoice(invoice);
    if (matches.length === 1) {
      return { booking: matches[0], matchedBy: "invoice", ambiguousInvoice: false };
    }
    if (matches.length > 1) {
      return { booking: null, matchedBy: "none", ambiguousInvoice: true };
    }
  }

  return { booking: null, matchedBy: "none", ambiguousInvoice: false };
}
