import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runWithStore } = require("../dist/utils/requestContext.js");
const { getCurrentStoreId } = require("../dist/modules/stores/stores.service.js");

test("getCurrentStoreId returns null (no fallback) for non-admin with no store context", async () => {
  const result = await runWithStore(undefined, () => getCurrentStoreId(), "employee");
  assert.equal(result, null);
});

test("getCurrentStoreId returns context storeId for non-admin when store is assigned", async () => {
  const result = await runWithStore(2, () => getCurrentStoreId(), "employee");
  assert.equal(result, 2);
});
