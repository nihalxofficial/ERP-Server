import test from "node:test";
import assert from "node:assert/strict";
import {
  buildScanDedupeKey,
  extractScanCode,
  resolveScanBooking,
} from "../dist/modules/scans/scan-code.js";

test("scan dedupe key blocks the same parcel but allows a resend with a new consignment", () => {
  const first = buildScanDedupeKey({
    storeId: 2,
    consignmentId: "CID-1",
    trackingCode: "TRK-1",
    invoice: "INV-1",
  });
  const duplicate = buildScanDedupeKey({
    storeId: 2,
    consignmentId: "CID-1",
    trackingCode: "TRK-1",
    invoice: "INV-1",
  });
  assert.equal(first, duplicate);

  const resend = buildScanDedupeKey({
    storeId: 2,
    consignmentId: "CID-2",
    trackingCode: "TRK-2",
    invoice: "INV-1-R-1",
  });
  assert.notEqual(first, resend);

  const otherStore = buildScanDedupeKey({
    storeId: 3,
    consignmentId: "CID-1",
    trackingCode: "TRK-1",
    invoice: "INV-1",
  });
  assert.notEqual(first, otherStore);
});

test("extractScanCode trims whitespace and strips scanner control/zero-width chars", () => {
  assert.equal(extractScanCode("  \u200B123456789\r\n\t "), "123456789");
  assert.equal(extractScanCode("  abC-123  "), "abC-123");
  assert.equal(extractScanCode("INV/2026/01"), "INV/2026/01");
  assert.equal(extractScanCode("   "), "");
});

test("extractScanCode extracts code from SteadFast/Packzy tracking URLs", () => {
  assert.equal(
    extractScanCode("https://steadfast.com.bd/t/SF-TRK-99"),
    "SF-TRK-99",
  );
  assert.equal(
    extractScanCode("https://portal.packzy.com/t/ABC123/?ref=sms"),
    "ABC123",
  );
  assert.equal(
    extractScanCode("steadfast.com.bd/track/consignment/987654/"),
    "987654",
  );
  assert.equal(
    extractScanCode("https://steadfast.com.bd/track?tracking_code=XYZ-777"),
    "XYZ-777",
  );
  assert.equal(
    extractScanCode("https://portal.packzy.com/status?cid=554433"),
    "554433",
  );
  assert.equal(extractScanCode("/t/RELATIVE-42"), "RELATIVE-42");
});

test("resolveScanBooking matches consignmentId, then trackingCode, then invoice (case-insensitive)", async () => {
  const calls = [];
  const booking = {
    id: 1,
    storeId: 1,
    consignmentId: "12345",
    trackingCode: "TRK-1",
    invoice: "INV-1",
    orderId: 99,
    lastStatus: "cancelled",
  };

  const result = await resolveScanBooking({
    rawCode: "  https://steadfast.com.bd/t/inv-1  ",
    storeId: 1,
    findLocal: async (field, value, scope) => {
      calls.push({ field, value, scope });
      if (scope === "current" && field === "invoice" && value.toLowerCase() === "inv-1") {
        return booking;
      }
      return null;
    },
    lookupRemote: async () => ({
      consignmentId: "12345",
      deliveryStatus: "cancelled",
      returnStatus: "cancelled_return_received",
    }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.matchedBy, "invoice");
  assert.equal(result.normalizedCode, "inv-1");
  assert.deepEqual(
    calls.map((c) => c.field),
    ["consignmentId", "trackingCode", "invoice"],
  );
  assert.equal(result.failures.length, 2);
});

test("resolveScanBooking resolves through SteadFast and matches local booking by returned CID", async () => {
  const booking = {
    id: 7,
    storeId: 2,
    consignmentId: "90001",
    trackingCode: "TRK-90001",
    invoice: "CUSTOM-7",
    orderId: 707,
    lastStatus: "in_review",
  };

  const result = await resolveScanBooking({
    rawCode: "OLD-ALIAS",
    storeId: 2,
    findLocal: async (field, value, scope) => {
      if (scope === "current" && field === "consignmentId" && value === "90001") {
        return booking;
      }
      return null;
    },
    lookupRemote: async (mode) => {
      if (mode === "cid") throw new Error("not found by cid");
      if (mode === "tracking") {
        return { consignmentId: "90001", invoice: "CUSTOM-7" };
      }
      return null;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.booking.id, 7);
  assert.equal(result.matchedBy, "consignmentId");
  assert.ok(result.failures.some((f) => f.step === "steadfast:cid"));
});

test("resolveScanBooking reports another store clearly (409)", async () => {
  const result = await resolveScanBooking({
    rawCode: "CID-OTHER",
    storeId: 1,
    findLocal: async (field, value, scope) => {
      if (scope === "other" && field === "consignmentId" && value === "CID-OTHER") {
        return {
          id: 9,
          storeId: 3,
          consignmentId: "CID-OTHER",
          trackingCode: null,
          invoice: "INV-9",
          orderId: 50,
          lastStatus: "cancelled",
        };
      }
      return null;
    },
    lookupRemote: async () => {
      throw new Error("404");
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(result.reason, "another_store");
  assert.match(result.message, /another store \(#3\)/i);
});

test("resolveScanBooking returns booking from another accessible store directly", async () => {
  const result = await resolveScanBooking({
    rawCode: "CID-STORE2",
    storeId: 1,
    findLocal: async (field, value, scope) => {
      if (scope === "current" && field === "consignmentId" && value === "CID-STORE2") {
        return {
          id: 12,
          storeId: 2,
          consignmentId: "CID-STORE2",
          trackingCode: "TRK-2",
          invoice: "INV-2",
          orderId: 77,
          lastStatus: "cancelled",
        };
      }
      return null;
    },
    lookupRemote: async () => ({
      consignmentId: "CID-STORE2",
      deliveryStatus: "cancelled",
      returnStatus: "cancelled_return_received",
    }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.booking.storeId, 2);
  assert.equal(result.booking.orderId, 77);
});

test("resolveScanBooking reports not booked in ERP clearly (both SteadFast hit and miss)", async () => {
  const miss = await resolveScanBooking({
    rawCode: "UNKNOWN-1",
    storeId: 1,
    findLocal: async () => null,
    lookupRemote: async () => {
      throw new Error("404 not found");
    },
  });
  assert.equal(miss.ok, false);
  assert.equal(miss.status, 404);
  assert.equal(miss.reason, "not_booked_in_erp");
  assert.match(miss.message, /not booked in ERP/i);
  assert.ok(miss.failures.length >= 6);

  const hit = await resolveScanBooking({
    rawCode: "SF-ONLY",
    storeId: 1,
    findLocal: async () => null,
    lookupRemote: async () => ({
      consignmentId: "777",
      trackingCode: "TRK-777",
    }),
  });
  assert.equal(hit.ok, false);
  assert.equal(hit.status, 404);
  assert.equal(hit.reason, "not_booked_in_erp");
  assert.match(hit.message, /exists in SteadFast but is not booked in ERP/i);
});

test("resolveScanBooking reports no order linked clearly (404)", async () => {
  const result = await resolveScanBooking({
    rawCode: "CID-ORPHAN",
    storeId: 1,
    findLocal: async (field, value, scope) => {
      if (scope === "current" && field === "consignmentId" && value === "CID-ORPHAN") {
        return {
          id: 11,
          storeId: 1,
          consignmentId: "CID-ORPHAN",
          trackingCode: null,
          invoice: "MANUAL-1",
          orderId: null,
          lastStatus: "cancelled",
        };
      }
      return null;
    },
    lookupRemote: async () => null,
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.equal(result.reason, "no_order_linked");
  assert.match(result.message, /no order is linked/i);
});
