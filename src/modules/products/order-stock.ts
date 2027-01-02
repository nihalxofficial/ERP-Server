import { normalizeSize, SIZE_NEEDS_REVIEW } from "../../utils/size-resolver";

export function normalizeWooOrderStatus(status?: string | null): string {
  return String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/^wc-/, "");
}

// Active statuses where stock must be out (= quantity - returnedQty).
// Includes CartFlows main-order status ("wcf-main-order" / "main-order").
export const DEDUCT_ORDER_STATUSES = new Set([
  "processing",
  "on-hold",
  "completed",
  "wcf-main-order",
  "main-order",
]);

// Cancelled / failed statuses reset outQty to 0 ONLY before dispatch.
export const RELEASE_BEFORE_DISPATCH_STATUSES = new Set([
  "cancelled",
  "canceled",
  "failed",
  "trash",
  "refunded",
]);

// Statuses that never change stock automatically.
export const UNCHANGED_ORDER_STATUSES = new Set([
  "pending",
  "wcf-pending",
  "checkout-draft",
  "auto-draft",
  "draft",
]);

export function isDispatchedCourierStatus(lastStatus?: string | null): boolean {
  const s = String(lastStatus ?? "").trim().toLowerCase();
  if (!s) return false;
  return s !== "in_review";
}

export interface ExistingOrderStockLine {
  id?: number;
  lineItemId: number;
  productId: number;
  size: string;
  outQty: number;
  returnedQty: number;
  needsReview: boolean;
}

export interface IncomingOrderStockLine {
  lineItemId: number;
  productId: number;
  name: string;
  sku?: string;
  quantity: number;
  size: string;
  needsReview: boolean;
}

export interface PlannedStockAdjustment {
  productId: number;
  productName: string;
  sku?: string;
  size: string;
  delta: number; // positive = deduct from stock (increase outQty), negative = restore to stock (decrease outQty)
  reason: "order_deduct" | "order_restock" | "order_edit_restore";
}

export interface PlannedOrderLineUpsert {
  lineItemId: number;
  productId: number;
  size: string;
  outQty: number;
  returnedQty: number;
  needsReview: boolean;
}

export interface SizeReviewScopeInput {
  selectedStoreId?: number | null;
  role?: string | null;
  accessibleStoreIds: number[];
}

export function resolveSizeReviewStoreId(
  input: SizeReviewScopeInput,
): number | null {
  const selected = Number(input.selectedStoreId) || 0;
  if (selected <= 0) return null;
  if (input.role === "admin") return selected;
  return input.accessibleStoreIds.includes(selected) ? selected : null;
}

export interface OrderStockSyncPlan {
  adjustments: PlannedStockAdjustment[];
  upserts: PlannedOrderLineUpsert[];
  skippedReviewLineIds: number[];
}

export function planOrderStockSync(params: {
  status: string;
  isDispatched: boolean;
  existingLines: ExistingOrderStockLine[];
  incomingLines: IncomingOrderStockLine[];
}): OrderStockSyncPlan {
  const status = normalizeWooOrderStatus(params.status);
  const normalizedExisting = params.existingLines.map((line) => ({
    ...line,
    size:
      line.size === SIZE_NEEDS_REVIEW ? line.size : normalizeSize(line.size),
  }));
  const normalizedIncoming = params.incomingLines.map((line) => ({
    ...line,
    size: line.needsReview
      ? SIZE_NEEDS_REVIEW
      : normalizeSize(line.size),
  }));
  const existingByLineId = new Map(
    normalizedExisting.map((line) => [line.lineItemId, line]),
  );
  const incomingIds = new Set(
    normalizedIncoming.map((line) => line.lineItemId),
  );

  const adjustments: PlannedStockAdjustment[] = [];
  const upserts: PlannedOrderLineUpsert[] = [];
  const skippedReviewLineIds: number[] = [];

  const shouldDeduct = DEDUCT_ORDER_STATUSES.has(status);
  const shouldRelease =
    RELEASE_BEFORE_DISPATCH_STATUSES.has(status) && !params.isDispatched;
  const shouldLeaveUnchanged =
    UNCHANGED_ORDER_STATUSES.has(status) ||
    (RELEASE_BEFORE_DISPATCH_STATUSES.has(status) && params.isDispatched);

  for (const incoming of normalizedIncoming) {
    const existing = existingByLineId.get(incoming.lineItemId);
    const quantity = Math.max(0, Math.round(Number(incoming.quantity) || 0));
    const returnedQty = existing ? Math.max(0, existing.returnedQty) : 0;

    if (incoming.needsReview) {
      const staffResolved =
        existing &&
        !existing.needsReview &&
        existing.size &&
        existing.size !== SIZE_NEEDS_REVIEW;
      if (!staffResolved) {
        skippedReviewLineIds.push(incoming.lineItemId);
        upserts.push({
          lineItemId: incoming.lineItemId,
          productId: incoming.productId,
          size: SIZE_NEEDS_REVIEW,
          outQty: existing?.outQty ?? 0,
          returnedQty,
          needsReview: true,
        });
        continue;
      }
    }

    const effectiveIncoming =
      incoming.needsReview && existing
        ? { ...incoming, size: existing.size, needsReview: false }
        : incoming;

    if (shouldLeaveUnchanged) {
      upserts.push({
        lineItemId: effectiveIncoming.lineItemId,
        productId: effectiveIncoming.productId,
        size: effectiveIncoming.size,
        outQty: existing?.outQty ?? 0,
        returnedQty,
        needsReview: false,
      });
      continue;
    }

    // If product or size changed on an existing line that has outQty > 0,
    // restore the old (productId, size) first (before dispatch only) so the
    // new (productId, size) gets the right deduction.
    let currentOutQty = existing?.outQty ?? 0;
    if (
      existing &&
      currentOutQty > 0 &&
      (existing.productId !== effectiveIncoming.productId ||
        existing.size !== effectiveIncoming.size)
    ) {
      if (params.isDispatched) {
        // After dispatch, do not shift stock automatically on line edit.
        upserts.push({
          lineItemId: existing.lineItemId,
          productId: existing.productId,
          size: existing.size,
          outQty: existing.outQty,
          returnedQty: existing.returnedQty,
          needsReview: false,
        });
        continue;
      }
      adjustments.push({
        productId: existing.productId,
        productName: effectiveIncoming.name,
        sku: effectiveIncoming.sku,
        size: existing.size,
        delta: -currentOutQty,
        reason: "order_edit_restore",
      });
      currentOutQty = 0;
    }

    const targetOutQty = shouldDeduct
      ? Math.max(0, quantity - returnedQty)
      : shouldRelease
        ? 0
        : currentOutQty;

    const delta = targetOutQty - currentOutQty;
    if (delta !== 0) {
      adjustments.push({
        productId: effectiveIncoming.productId,
        productName: effectiveIncoming.name,
        sku: effectiveIncoming.sku,
        size: effectiveIncoming.size,
        delta,
        reason: delta > 0 ? "order_deduct" : "order_restock",
      });
    }

    upserts.push({
      lineItemId: effectiveIncoming.lineItemId,
      productId: effectiveIncoming.productId,
      size: effectiveIncoming.size,
      outQty: targetOutQty,
      returnedQty,
      needsReview: false,
    });
  }

  // Handle removed lines (present in OrderStockLine but absent from order.line_items).
  for (const existing of normalizedExisting) {
    if (incomingIds.has(existing.lineItemId)) continue;
    if (!params.isDispatched && !shouldLeaveUnchanged && existing.outQty > 0) {
      adjustments.push({
        productId: existing.productId,
        productName: `Product #${existing.productId}`,
        size: existing.size,
        delta: -existing.outQty,
        reason: "order_restock",
      });
      upserts.push({
        lineItemId: existing.lineItemId,
        productId: existing.productId,
        size: existing.size,
        outQty: 0,
        returnedQty: existing.returnedQty,
        needsReview: false,
      });
    }
  }

  return { adjustments, upserts, skippedReviewLineIds };
}
