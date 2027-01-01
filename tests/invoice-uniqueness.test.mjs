import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildAutoBookInvoice,
  formatInvoiceConflict,
  formatSteadfastPanelDuplicateMessage,
  isInvoiceBookingInProgress,
  isSteadfastDuplicateInvoiceError,
} = require("../dist/modules/courier/invoice-uniqueness.js");

const NOW = new Date("2027-01-12T10:00:00Z").getTime();
const storeNames = new Map([
  [1, "Main Shop"],
  [2, "Second Shop"],
  [3, "Secret Shop"],
]);

test("same store conflict includes Order, CID, and short date", () => {
  const result = formatInvoiceConflict({
    invoice: "1001",
    existing: {
      id: 1,
      storeId: 1,
      invoice: "1001",
      orderId: 523,
      consignmentId: "1424107",
      status: "booked",
      createdAt: new Date("2027-01-12T04:00:00Z"),
      updatedAt: new Date("2027-01-12T04:00:00Z"),
    },
    currentStoreId: 1,
    storeNameById: storeNames,
    accessibleStoreIds: new Set([1]),
    isAdmin: false,
    nowMs: NOW,
  });

  assert.equal(result.code, "INVOICE_DUPLICATE");
  assert.equal(result.field, "invoice");
  assert.equal(
    result.message,
    "Invoice 1001 is already used in this store (Order #523, CID 1424107, 12 Jan). Enter a different invoice.",
  );
});

test("other accessible store conflict includes store name, Order, and CID", () => {
  const result = formatInvoiceConflict({
    invoice: "1001",
    existing: {
      id: 2,
      storeId: 2,
      invoice: "1001",
      orderId: 88,
      consignmentId: "1424999",
      status: "booked",
      createdAt: new Date("2027-01-10T04:00:00Z"),
      updatedAt: new Date("2027-01-10T04:00:00Z"),
    },
    currentStoreId: 1,
    storeNameById: storeNames,
    accessibleStoreIds: new Set([1, 2]),
    isAdmin: false,
    nowMs: NOW,
  });

  assert.equal(result.code, "INVOICE_DUPLICATE");
  assert.equal(
    result.message,
    "Invoice 1001 is already used in store Second Shop (Order #88, CID 1424999). Enter a different invoice.",
  );
});

test("admin sees other store conflict details", () => {
  const result = formatInvoiceConflict({
    invoice: "1001",
    existing: {
      id: 3,
      storeId: 3,
      invoice: "1001",
      orderId: 91,
      consignmentId: "1555000",
      status: "booked",
      createdAt: new Date("2027-01-10T04:00:00Z"),
      updatedAt: new Date("2027-01-10T04:00:00Z"),
    },
    currentStoreId: 1,
    storeNameById: storeNames,
    accessibleStoreIds: new Set([1]),
    isAdmin: true,
    nowMs: NOW,
  });

  assert.equal(
    result.message,
    "Invoice 1001 is already used in store Secret Shop (Order #91, CID 1555000). Enter a different invoice.",
  );
});

test("inaccessible store conflict redacts store name, Order, CID, and date", () => {
  const result = formatInvoiceConflict({
    invoice: "1001",
    existing: {
      id: 4,
      storeId: 3,
      invoice: "1001",
      orderId: 88,
      consignmentId: "1424999",
      status: "booked",
      createdAt: new Date("2027-01-10T04:00:00Z"),
      updatedAt: new Date("2027-01-10T04:00:00Z"),
    },
    currentStoreId: 1,
    storeNameById: storeNames,
    accessibleStoreIds: new Set([1, 2]),
    isAdmin: false,
    nowMs: NOW,
  });

  assert.equal(result.code, "INVOICE_DUPLICATE");
  assert.equal(
    result.message,
    "Invoice 1001 is already used in another store. Enter a different invoice.",
  );
  assert.equal(result.message.includes("Secret Shop"), false);
  assert.equal(result.message.includes("88"), false);
  assert.equal(result.message.includes("1424999"), false);
});

test("fresh pending booking returns in-progress message", () => {
  const result = formatInvoiceConflict({
    invoice: "1001",
    existing: {
      id: 5,
      storeId: 3,
      invoice: "1001",
      orderId: 88,
      consignmentId: null,
      status: "pending",
      createdAt: new Date(NOW - 10_000),
      updatedAt: new Date(NOW - 10_000),
    },
    currentStoreId: 1,
    storeNameById: storeNames,
    accessibleStoreIds: new Set([1]),
    isAdmin: false,
    nowMs: NOW,
  });

  assert.equal(result.code, "INVOICE_IN_PROGRESS");
  assert.equal(result.message, "Invoice 1001 is being booked right now.");
  assert.equal(
    isInvoiceBookingInProgress(
      { status: "pending", updatedAt: new Date(NOW - 5 * 60_000) },
      NOW,
    ),
    false,
  );
});

test("Steadfast duplicate error detection and message match spec", () => {
  assert.equal(
    isSteadfastDuplicateInvoiceError("The invoice has already been taken."),
    true,
  );
  assert.equal(
    isSteadfastDuplicateInvoiceError(
      "SteadFast rejected this invoice because it has already been used on SteadFast.",
    ),
    true,
  );
  assert.equal(
    isSteadfastDuplicateInvoiceError("Recipient phone is invalid."),
    false,
  );
  assert.equal(
    formatSteadfastPanelDuplicateMessage("1001"),
    "Steadfast already has invoice 1001. It may have been booked from the Steadfast panel.",
  );
});

test("auto-book invoice uses S{storeId}-{orderNumber}", () => {
  assert.equal(buildAutoBookInvoice(2, "523"), "S2-523");
  assert.equal(buildAutoBookInvoice(1, 1001), "S1-1001");
});
