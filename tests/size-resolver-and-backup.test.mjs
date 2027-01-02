import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSize,
  resolveOrderLineSize,
  SIZE_NEEDS_REVIEW,
} from "../dist/utils/size-resolver.js";
import { normalizeStockBackupTables } from "../dist/modules/backups/backup-normalize.js";

test("size resolver checks line meta (including display_key/display_value) first", () => {
  const resolved = resolveOrderLineSize({
    lineItem: {
      product_id: 10,
      variation_id: 100,
      meta_data: [
        { key: "pa_custom", display_key: "Select Size", value: "xl", display_value: "XL" },
      ],
    },
    variationAttributes: [{ name: "Size", option: "M" }],
    orderMeta: [{ key: "billing_size", value: "S" }],
    totalLineItems: 1,
  });
  assert.equal(resolved.size, "XL");
  assert.equal(resolved.source, "line_meta");
  assert.equal(resolved.needsReview, false);
});

test("size resolver falls back to variation attributes by variation_id", () => {
  const resolved = resolveOrderLineSize({
    lineItem: { product_id: 10, variation_id: 101, meta_data: [] },
    variationAttributes: [{ name: "Size", slug: "pa_size", option: "xxl" }],
    orderMeta: [{ key: "size", value: "S" }],
    totalLineItems: 1,
  });
  assert.equal(resolved.size, "2XL");
  assert.equal(resolved.source, "variation");
  assert.equal(resolved.needsReview, false);
});

test("size resolver uses order meta ONLY for single-item orders", () => {
  const single = resolveOrderLineSize({
    lineItem: { product_id: 10, meta_data: [] },
    orderMeta: [{ key: "billing_size", value: "m" }],
    totalLineItems: 1,
  });
  assert.equal(single.size, "M");
  assert.equal(single.source, "order_meta");
  assert.equal(single.needsReview, false);

  const multi = resolveOrderLineSize({
    lineItem: { product_id: 10, meta_data: [] },
    orderMeta: [{ key: "billing_size", value: "M" }],
    totalLineItems: 2,
    productHasSizes: true,
  });
  assert.equal(multi.size, SIZE_NEEDS_REVIEW);
  assert.equal(multi.source, "needs_review");
  assert.equal(multi.needsReview, true);
});

test("size resolver returns unsized for simple non-sized products and normalizes tokens", () => {
  const unsized = resolveOrderLineSize({
    lineItem: { product_id: 20, meta_data: [] },
    totalLineItems: 1,
    productHasSizes: false,
  });
  assert.equal(unsized.size, "");
  assert.equal(unsized.source, "unsized");
  assert.equal(unsized.needsReview, false);
  assert.equal(normalizeSize("  m "), "M");
  assert.equal(normalizeSize(" 2xl "), "2XL");
  assert.equal(normalizeSize("42"), "42");
});

test("normalizeSize canonicalizes display labels and XXL aliases", () => {
  assert.equal(normalizeSize("Xl – (29-34)"), "XL");
  assert.equal(normalizeSize("xl"), "XL");
  assert.equal(normalizeSize("XL"), "XL");
  assert.equal(normalizeSize("XXL"), "2XL");
  assert.equal(normalizeSize("xxl"), "2XL");
  assert.equal(normalizeSize("2XL"), "2XL");
  assert.equal(normalizeSize("Size: XL"), "XL");
  assert.equal(normalizeSize("XXL – (43-46)"), "2XL");
  assert.equal(normalizeSize("m, l, xl"), "m, l, xl");
});

test("backup normalize handles new backup round trip with OrderStockLine and size", () => {
  const raw = {
    erpProductMeta: [{ id: 1, storeId: 1, productId: 10, size: "L", stock: 8, cost: 200 }],
    orderStockLines: [{ id: 1, storeId: 1, orderId: 99, lineItemId: 5, productId: 10, size: "L", outQty: 2, returnedQty: 0, needsReview: false }],
    stockLogs: [{ id: 1, productId: 10, size: "L", quantity: 2 }],
    lowStockAlerts: [{ id: 1, productId: 10, size: "L", stock: 1, threshold: 2 }],
    scanEventItems: [{ id: 1, scanId: 1, productId: 10, size: "L", name: "Tee", quantity: 1 }],
  };
  const out = normalizeStockBackupTables(raw);
  assert.equal(out.warnings.length, 0);
  assert.equal(out.erpProductMeta[0].size, "L");
  assert.equal(out.orderStockLines.length, 1);
  assert.equal(out.orderStockLines[0].outQty, 2);
  assert.equal(out.stockLogs[0].size, "L");
  assert.equal(out.lowStockAlerts[0].size, "L");
  assert.equal(out.scanEventItems[0].size, "L");
});

test("backup normalize restores legacy backup (missing size and OrderStockLine) with warning", () => {
  const legacy = {
    erpProductMeta: [{ id: 1, storeId: 1, productId: 10, stock: 5, cost: 200 }],
    stockLogs: [{ id: 1, productId: 10, quantity: 2 }],
    lowStockAlerts: [{ id: 1, productId: 10, stock: 1, threshold: 2 }],
    scanEventItems: [{ id: 1, scanId: 1, productId: 10, name: "Tee", quantity: 1 }],
  };
  const out = normalizeStockBackupTables(legacy);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /OrderStockLine.*go-live script/i);
  assert.equal(out.orderStockLines.length, 0);
  assert.equal(out.erpProductMeta[0].size, "");
  assert.equal(out.stockLogs[0].size, "");
  assert.equal(out.lowStockAlerts[0].size, "");
  assert.equal(out.scanEventItems[0].size, "");
});
