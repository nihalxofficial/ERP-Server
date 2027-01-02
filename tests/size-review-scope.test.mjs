import test from "node:test";
import assert from "node:assert/strict";
import { resolveSizeReviewStoreId } from "../dist/modules/products/order-stock.js";
import {
  listSizeReviewLines,
  resolveSizeReviewLine,
} from "../dist/modules/products/order-stock.service.js";
import { prisma } from "../dist/prisma.js";
import { runWithStore } from "../dist/utils/requestContext.js";

test("size review never defaults to all stores when no store is selected", () => {
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: null,
      role: "admin",
      accessibleStoreIds: [1, 2],
    }),
    null,
  );
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: undefined,
      role: "employee",
      accessibleStoreIds: [1, 2],
    }),
    null,
  );
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: 0,
      role: "admin",
      accessibleStoreIds: [1],
    }),
    null,
  );
});

test("listSizeReviewLines does not query all stores when none is selected", async () => {
  const originalFindMany = prisma.orderStockLine.findMany;
  let calls = 0;
  prisma.orderStockLine.findMany = async () => {
    calls += 1;
    return [];
  };
  try {
    const rows = await runWithStore(undefined, () =>
      listSizeReviewLines({ id: "admin-1", role: "admin" }),
    );
    assert.deepEqual(rows, []);
    assert.equal(calls, 0);
  } finally {
    prisma.orderStockLine.findMany = originalFindMany;
  }
});

test("listSizeReviewLines scopes the query to the selected store", async () => {
  const originalFindMany = prisma.orderStockLine.findMany;
  let capturedWhere = null;
  prisma.orderStockLine.findMany = async (args) => {
    capturedWhere = args.where;
    return [];
  };
  try {
    await runWithStore(2, () =>
      listSizeReviewLines({ id: "admin-1", role: "admin" }),
    );
    assert.deepEqual(capturedWhere, { needsReview: true, storeId: 2 });
  } finally {
    prisma.orderStockLine.findMany = originalFindMany;
  }
});

test("resolveSizeReviewLine loads by id inside the accessible selected store only", async () => {
  const originalFindFirst = prisma.orderStockLine.findFirst;
  const originalUserStoreFindMany = prisma.userStore.findMany;
  let capturedWhere = null;
  prisma.orderStockLine.findFirst = async (args) => {
    capturedWhere = args.where;
    return null;
  };
  prisma.userStore.findMany = async () => [{ storeId: 1 }];
  try {
    await assert.rejects(
      () =>
        runWithStore(2, () =>
          resolveSizeReviewLine(44, {
            size: "XL",
            actorId: "staff-1",
            actorRole: "employee",
          }),
        ),
      (error) => error.status === 404,
    );
    assert.equal(capturedWhere, null);

    await assert.rejects(
      () =>
        runWithStore(1, () =>
          resolveSizeReviewLine(44, {
            size: "XL",
            actorId: "staff-1",
            actorRole: "employee",
          }),
        ),
      (error) => error.status === 404,
    );
    assert.deepEqual(capturedWhere, { id: 44, storeId: 1 });
  } finally {
    prisma.orderStockLine.findFirst = originalFindFirst;
    prisma.userStore.findMany = originalUserStoreFindMany;
  }
});

test("size review only resolves inside the selected accessible store", () => {
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: 2,
      role: "employee",
      accessibleStoreIds: [1, 2],
    }),
    2,
  );
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: 3,
      role: "employee",
      accessibleStoreIds: [1, 2],
    }),
    null,
  );
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: 3,
      role: "employee",
      accessibleStoreIds: [],
    }),
    null,
  );
  assert.equal(
    resolveSizeReviewStoreId({
      selectedStoreId: 2,
      role: "admin",
      accessibleStoreIds: [],
    }),
    2,
  );
});
