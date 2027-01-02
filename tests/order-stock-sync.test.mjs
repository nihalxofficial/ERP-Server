import test from "node:test";
import assert from "node:assert/strict";
import {
  isDispatchedCourierStatus,
  planOrderStockSync,
} from "../dist/modules/products/order-stock.js";
import {
  resolveAllOrderLineSizes,
  SIZE_NEEDS_REVIEW,
} from "../dist/utils/size-resolver.js";

test("isDispatchedCourierStatus treats only non-empty statuses past in_review as dispatched", () => {
  assert.equal(isDispatchedCourierStatus(null), false);
  assert.equal(isDispatchedCourierStatus(""), false);
  assert.equal(isDispatchedCourierStatus("in_review"), false);
  assert.equal(isDispatchedCourierStatus("IN_REVIEW"), false);
  assert.equal(isDispatchedCourierStatus("pending"), true);
  assert.equal(isDispatchedCourierStatus("delivered"), true);
  assert.equal(isDispatchedCourierStatus("cancelled_return_proccessing"), true);
});

test("duplicate webhook produces zero adjustments (idempotent)", () => {
  const first = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
  });
  assert.equal(first.adjustments.length, 1);
  assert.equal(first.adjustments[0].delta, 2);

  const duplicate = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: first.upserts,
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
  });
  assert.equal(duplicate.adjustments.length, 0);
});

test("order bump / merged upsell / child order deducts only the added delta", () => {
  const afterUpsell = planOrderStockSync({
    status: "wcf-main-order",
    isDispatched: false,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 1, returnedQty: 0, needsReview: false }],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 1, size: "M", needsReview: false },
      { lineItemId: 2, productId: 20, name: "Cap", quantity: 1, size: "", needsReview: false },
    ],
  });
  assert.equal(afterUpsell.adjustments.length, 1);
  assert.equal(afterUpsell.adjustments[0].productId, 20);
  assert.equal(afterUpsell.adjustments[0].delta, 1);
});

test("multi-size order tracks each line independently", () => {
  const plan = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false },
      { lineItemId: 2, productId: 10, name: "Tee", quantity: 1, size: "L", needsReview: false },
    ],
  });
  assert.equal(plan.adjustments.length, 2);
  assert.deepEqual(
    plan.adjustments.map((a) => [a.size, a.delta]),
    [["M", 2], ["L", 1]],
  );
});

test("cancel before dispatch restores stock; cancel after dispatch leaves stock unchanged", () => {
  const beforeDispatch = planOrderStockSync({
    status: "cancelled",
    isDispatched: false,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 0, needsReview: false }],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
  });
  assert.equal(beforeDispatch.adjustments.length, 1);
  assert.equal(beforeDispatch.adjustments[0].delta, -2);
  assert.equal(beforeDispatch.upserts[0].outQty, 0);

  const afterDispatch = planOrderStockSync({
    status: "cancelled",
    isDispatched: true,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 0, needsReview: false }],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
  });
  assert.equal(afterDispatch.adjustments.length, 0);
  assert.equal(afterDispatch.upserts[0].outQty, 2);
});

test("webhook after return does NOT re-deduct stock (target = quantity - returnedQty)", () => {
  const plan = planOrderStockSync({
    status: "completed",
    isDispatched: true,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 0, returnedQty: 2, needsReview: false }],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
  });
  assert.equal(plan.adjustments.length, 0);
  assert.equal(plan.upserts[0].outQty, 0);
});

test("unknown size triggers zero stock change and marks line needsReview", () => {
  const plan = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: SIZE_NEEDS_REVIEW, needsReview: true }],
  });
  assert.equal(plan.adjustments.length, 0);
  assert.deepEqual(plan.skippedReviewLineIds, [1]);
  assert.equal(plan.upserts[0].needsReview, true);
  assert.equal(plan.upserts[0].outQty, 0);
});

test("'XL' stock and 'Xl – (29-34)' order resolve and deduct the same XL size", () => {
  const resolved = resolveAllOrderLineSizes(
    {
      id: 900,
      meta_data: [{ key: "_billing_size", value: "Xl – (29-34)" }],
      line_items: [
        { id: 1, product_id: 10, name: "Shirt", quantity: 2, meta_data: [] },
      ],
    },
    { sizedProductIds: new Set([10]) },
  );
  const plan = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [],
    incomingLines: [
      {
        lineItemId: 1,
        productId: 10,
        name: "Shirt",
        quantity: 2,
        size: resolved[0].resolved.size,
        needsReview: resolved[0].resolved.needsReview,
      },
    ],
  });
  assert.equal(plan.adjustments.length, 1);
  assert.equal(plan.adjustments[0].size, "XL");
  assert.equal(plan.adjustments[0].delta, 2);
  assert.equal(plan.upserts[0].size, "XL");
});

test("staff-resolved size overrides needsReview on later syncs", () => {
  const plan = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [
      { lineItemId: 1, productId: 10, size: "XL", outQty: 0, returnedQty: 0, needsReview: false },
    ],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: SIZE_NEEDS_REVIEW, needsReview: true },
    ],
  });
  assert.deepEqual(plan.skippedReviewLineIds, []);
  assert.equal(plan.adjustments.length, 1);
  assert.equal(plan.adjustments[0].size, "XL");
  assert.equal(plan.adjustments[0].delta, 2);
  assert.equal(plan.upserts[0].size, "XL");
  assert.equal(plan.upserts[0].needsReview, false);
});

test("edited size before dispatch restores old size and deducts new size; removed line restores", () => {
  const edited = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [
      { lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 0, needsReview: false },
      { lineItemId: 2, productId: 20, size: "S", outQty: 1, returnedQty: 0, needsReview: false },
    ],
    incomingLines: [
      { lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "L", needsReview: false },
    ],
  });
  assert.deepEqual(
    edited.adjustments.map((a) => [a.productId, a.size, a.delta]),
    [
      [10, "M", -2],
      [10, "L", 2],
      [20, "S", -1],
    ],
  );
});

test("pending and checkout-draft leave stock unchanged", () => {
  for (const status of ["pending", "checkout-draft", "wc-checkout-draft"]) {
    const plan = planOrderStockSync({
      status,
      isDispatched: false,
      existingLines: [],
      incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
    });
    assert.equal(plan.adjustments.length, 0);
  }
});

test("processing, on-hold, completed and wcf-main-order deduct stock", () => {
  for (const status of ["processing", "on-hold", "completed", "wcf-main-order", "wc-processing"]) {
    const plan = planOrderStockSync({
      status,
      isDispatched: false,
      existingLines: [],
      incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 3, size: "XL", needsReview: false }],
    });
    assert.equal(plan.adjustments.length, 1, status);
    assert.equal(plan.adjustments[0].delta, 3, status);
    assert.equal(plan.adjustments[0].size, "XL", status);
  }
});

test("failed, refunded and trash restore only before dispatch", () => {
  for (const status of ["failed", "refunded", "trash"]) {
    const before = planOrderStockSync({
      status,
      isDispatched: false,
      existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 0, needsReview: false }],
      incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
    });
    assert.equal(before.adjustments.length, 1, status);
    assert.equal(before.adjustments[0].delta, -2, status);
    assert.equal(before.upserts[0].outQty, 0, status);

    const after = planOrderStockSync({
      status,
      isDispatched: true,
      existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 0, needsReview: false }],
      incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 2, size: "M", needsReview: false }],
    });
    assert.equal(after.adjustments.length, 0, status);
    assert.equal(after.upserts[0].outQty, 2, status);
  }
});

test("order line quantity edits apply only the delta", () => {
  const increase = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 1, needsReview: false }],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 4, size: "M", needsReview: false }],
  });
  assert.equal(increase.adjustments.length, 1);
  assert.equal(increase.adjustments[0].delta, 1);
  assert.equal(increase.upserts[0].outQty, 3);

  const decrease = planOrderStockSync({
    status: "processing",
    isDispatched: false,
    existingLines: [{ lineItemId: 1, productId: 10, size: "M", outQty: 2, returnedQty: 1, needsReview: false }],
    incomingLines: [{ lineItemId: 1, productId: 10, name: "Tee", quantity: 1, size: "M", needsReview: false }],
  });
  assert.equal(decrease.adjustments.length, 1);
  assert.equal(decrease.adjustments[0].delta, -2);
  assert.equal(decrease.upserts[0].outQty, 0);
});
