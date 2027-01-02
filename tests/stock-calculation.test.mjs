import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ERP_STOCK,
  summarizeProductMetaRows,
} from "../dist/modules/products/products.stock.js";

test("summarizeProductMetaRows defaults new products to stock 10", () => {
  assert.equal(DEFAULT_ERP_STOCK, 10);
  const summary = summarizeProductMetaRows([]);
  assert.equal(summary.stock, 10);
  assert.equal(summary.cost, 0);
  assert.equal(summary.isSized, false);
});

test("summarizeProductMetaRows normalizes sizes, allows negative stock and shares one cost", () => {
  const summary = summarizeProductMetaRows([
    { size: "xl", stock: -2, cost: 120 },
    { size: "XXL", stock: 4, cost: 0 },
  ]);
  assert.equal(summary.isSized, true);
  assert.equal(summary.stock, 2);
  assert.equal(summary.cost, 120);
  assert.deepEqual(
    summary.sizes.map((row) => [row.size, row.stock, row.cost]),
    [
      ["2XL", 4, 120],
      ["XL", -2, 120],
    ],
  );
});

test("summarizeProductMetaRows never hides legacy unsized stock next to sizes", () => {
  const summary = summarizeProductMetaRows([
    { size: "XL", stock: 3, cost: 50 },
    { size: "", stock: 5, cost: 0 },
  ]);
  assert.equal(summary.isSized, true);
  assert.equal(summary.stock, 8);
  assert.equal(summary.cost, 50);
  const unsized = summary.sizes.find((row) => row.size === "");
  assert.ok(unsized);
  assert.equal(unsized.stock, 5);
  assert.equal(unsized.cost, 50);
});
