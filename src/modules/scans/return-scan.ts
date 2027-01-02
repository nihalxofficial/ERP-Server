export interface ScanEligibilityResult {
  allowed: boolean;
  reason?: "delivered" | "undispatched";
  message?: string;
  isPartialDelivery: boolean;
}

export function checkReturnScanEligibility(
  parcelStatus?: string | null,
  returnStatus?: string | null,
): ScanEligibilityResult {
  const p = String(parcelStatus ?? "").trim().toLowerCase();
  const r = String(returnStatus ?? "").trim().toLowerCase();
  const combined = r || p;

  if (!combined || combined === "in_review") {
    return {
      allowed: false,
      reason: "undispatched",
      message:
        "This parcel has not been dispatched yet (still in_review). Cannot restock an undispatched parcel.",
      isPartialDelivery: false,
    };
  }

  if (p === "delivered" && !r.includes("return")) {
    return {
      allowed: false,
      reason: "delivered",
      message:
        "This parcel is marked delivered. For a delivered customer return, use manual Stock In.",
      isPartialDelivery: false,
    };
  }

  const isPartialDelivery =
    p.startsWith("partial_delivered") || r.startsWith("partial_delivered");

  return { allowed: true, isPartialDelivery };
}

export interface ReturnLineCandidate {
  lineItemId: number;
  productId: number;
  name: string;
  size: string;
  outQty: number;
}

export function selectReturnScanLines(params: {
  candidates: ReturnLineCandidate[];
  isPartialDelivery: boolean;
  requestedItems?: Array<{ lineItemId: number; quantity: number }>;
}): {
  requiresSelection: boolean;
  selected: Array<{
    lineItemId: number;
    productId: number;
    name: string;
    size: string;
    quantity: number;
  }>;
} {
  const open = params.candidates.filter((c) => c.outQty > 0);
  const hasRequestedItems = Boolean(
    params.requestedItems && params.requestedItems.length > 0,
  );
  if (params.isPartialDelivery && !hasRequestedItems) {
    return { requiresSelection: true, selected: [] };
  }

  if (params.requestedItems && params.requestedItems.length > 0) {
    const byId = new Map(open.map((line) => [line.lineItemId, line]));
    const selected: Array<{
      lineItemId: number;
      productId: number;
      name: string;
      size: string;
      quantity: number;
    }> = [];
    for (const req of params.requestedItems) {
      const line = byId.get(req.lineItemId);
      if (!line) continue;
      const qty = Math.min(
        line.outQty,
        Math.max(0, Math.round(Number(req.quantity) || 0)),
      );
      if (qty > 0) {
        selected.push({
          lineItemId: line.lineItemId,
          productId: line.productId,
          name: line.name,
          size: line.size,
          quantity: qty,
        });
      }
    }
    return { requiresSelection: false, selected };
  }

  return {
    requiresSelection: false,
    selected: open.map((line) => ({
      lineItemId: line.lineItemId,
      productId: line.productId,
      name: line.name,
      size: line.size,
      quantity: line.outQty,
    })),
  };
}

export function calculateReturnRestockState(params: {
  stockBefore: number;
  outQty: number;
  returnedQty: number;
  quantity: number;
}) {
  const restockQty = Math.min(
    Math.max(0, Math.trunc(Number(params.outQty) || 0)),
    Math.max(0, Math.round(Number(params.quantity) || 0)),
  );
  return {
    restockQty,
    stockAfter: Number(params.stockBefore || 0) + restockQty,
    outQtyAfter: Math.max(0, Number(params.outQty || 0) - restockQty),
    returnedQtyAfter: Number(params.returnedQty || 0) + restockQty,
  };
}
