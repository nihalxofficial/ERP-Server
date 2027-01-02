import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateReturnRestockState,
  checkReturnScanEligibility,
  selectReturnScanLines,
} from "../dist/modules/scans/return-scan.js";
import { planOrderStockSync } from "../dist/modules/products/order-stock.js";

test("checkReturnScanEligibility blocks undispatched and delivered parcels", () => {
  assert.equal(checkReturnScanEligibility("", "").allowed, false);
  assert.equal(checkReturnScanEligibility("in_review", "").allowed, false);
  assert.equal(checkReturnScanEligibility("in_review", "").reason, "undispatched");

  assert.equal(checkReturnScanEligibility("delivered", "").allowed, false);
  assert.equal(checkReturnScanEligibility("delivered", "").reason, "delivered");

  assert.equal(checkReturnScanEligibility("cancelled", "").allowed, true);
  assert.equal(
    checkReturnScanEligibility("cancelled", "cancelled_return_proccessing").allowed,
    true,
  );
  assert.equal(
    checkReturnScanEligibility("partial_delivered", "partial_delivered_return_received")
      .isPartialDelivery,
    true,
  );
});

test("selectReturnScanLines restocks all outQty on full return and prompts on partial delivery", () => {
  const candidates = [
    { lineItemId: 1, productId: 10, name: "Tee", size: "M", outQty: 2 },
    { lineItemId: 2, productId: 10, name: "Tee", size: "L", outQty: 1 },
  ];

  const full = selectReturnScanLines({
    candidates,
    isPartialDelivery: false,
  });
  assert.equal(full.requiresSelection, false);
  assert.deepEqual(
    full.selected.map((s) => [s.lineItemId, s.size, s.quantity]),
    [
      [1, "M", 2],
      [2, "L", 1],
    ],
  );

  const partialPrompt = selectReturnScanLines({
    candidates,
    isPartialDelivery: true,
  });
  assert.equal(partialPrompt.requiresSelection, true);

  const partialEmpty = selectReturnScanLines({
    candidates,
    isPartialDelivery: true,
    requestedItems: [],
  });
  assert.equal(partialEmpty.requiresSelection, true);

  const partialChosen = selectReturnScanLines({
    candidates,
    isPartialDelivery: true,
    requestedItems: [{ lineItemId: 2, quantity: 1 }],
  });
  assert.equal(partialChosen.requiresSelection, false);
  assert.deepEqual(
    partialChosen.selected.map((s) => [s.lineItemId, s.size, s.quantity]),
    [[2, "L", 1]],
  );
});

test("return restock updates stock, outQty and returnedQty together (including 0 stock)", () => {
  const partial = calculateReturnRestockState({
    stockBefore: 0,
    outQty: 3,
    returnedQty: 0,
    quantity: 2,
  });
  assert.deepEqual(partial, {
    restockQty: 2,
    stockAfter: 2,
    outQtyAfter: 1,
    returnedQtyAfter: 2,
  });

  const second = calculateReturnRestockState({
    stockBefore: partial.stockAfter,
    outQty: partial.outQtyAfter,
    returnedQty: partial.returnedQtyAfter,
    quantity: 5,
  });
  assert.deepEqual(second, {
    restockQty: 1,
    stockAfter: 3,
    outQtyAfter: 0,
    returnedQtyAfter: 3,
  });
});

test("Task 6: return -> webhook -> no deduction; rebook resets returnedQty -> deducted once", () => {
  // After return scan: outQty = 0, returnedQty = 2
  const afterReturnWebhook = planOrderStockSync({
    status: "processing",
    isDispatched: true,
    existingLines: [
      { lineItemId: 1, productId: 10, size: "M", outQty: 0, returnedQty: 2, needsReview: false },
    ],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false },
    ],
  });
  assert.equal(afterReturnWebhook.adjustments.length, 0);
  assert.equal(afterReturnWebhook.upserts[0].outQty, 0);

  // Resend resets returnedQty = 0 and runs syncOrderStock -> deducts once
  const resendSync = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [
      { lineItemId: 1, productId: 10, size: "M", outQty: 0, returnedQty: 0, needsReview: false },
    ],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false },
    ],
  });
  assert.equal(resendSync.adjustments.length, 1);
  assert.equal(resendSync.adjustments[0].delta, 2);
  assert.equal(resendSync.upserts[0].outQty, 2);

  // Subsequent webhook is idempotent (no double deduction)
  const afterResendWebhook = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: resendSync.upserts,
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false },
    ],
  });
  assert.equal(afterResendWebhook.adjustments.length, 0);
});
