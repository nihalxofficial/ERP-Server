import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  matchSteadfastWebhookBooking,
} = require("../dist/modules/webhooks/steadfast-webhook-match.js");

const b1 = {
  id: 1,
  orderId: 101,
  storeId: 1,
  consignmentId: "1424107",
  trackingCode: "TRK1",
  invoice: "1001",
};
const b2 = {
  id: 2,
  orderId: 202,
  storeId: 2,
  consignmentId: "1424999",
  trackingCode: "TRK2",
  invoice: "1001",
};

test("webhook matches by consignmentId first even when invoice is duplicated", async () => {
  const result = await matchSteadfastWebhookBooking({
    consignmentId: "1424107",
    trackingCode: "",
    invoice: "1001",
    findByConsignmentId: async () => [b1],
    findByTrackingCode: async () => [],
    findByInvoice: async () => [b1, b2],
  });

  assert.equal(result.booking?.id, 1);
  assert.equal(result.matchedBy, "consignmentId");
  assert.equal(result.ambiguousInvoice, false);
});

test("webhook refuses to match by invoice when more than one booking has it", async () => {
  const result = await matchSteadfastWebhookBooking({
    consignmentId: "",
    trackingCode: "",
    invoice: "1001",
    findByConsignmentId: async () => [],
    findByTrackingCode: async () => [],
    findByInvoice: async () => [b1, b2],
  });

  assert.equal(result.booking, null);
  assert.equal(result.matchedBy, "none");
  assert.equal(result.ambiguousInvoice, true);
});

test("webhook matches by invoice when exactly one booking has it", async () => {
  const result = await matchSteadfastWebhookBooking({
    consignmentId: "",
    trackingCode: "",
    invoice: "UNIQUE-99",
    findByConsignmentId: async () => [],
    findByTrackingCode: async () => [],
    findByInvoice: async () => [b1],
  });

  assert.equal(result.booking?.id, 1);
  assert.equal(result.matchedBy, "invoice");
  assert.equal(result.ambiguousInvoice, false);
});

test("webhook matches by trackingCode when unique and skips ambiguous trackingCode", async () => {
  const ok = await matchSteadfastWebhookBooking({
    consignmentId: "",
    trackingCode: "TRK2",
    invoice: "1001",
    findByConsignmentId: async () => [],
    findByTrackingCode: async () => [b2],
    findByInvoice: async () => [b1, b2],
  });
  assert.equal(ok.booking?.id, 2);
  assert.equal(ok.matchedBy, "trackingCode");

  const amb = await matchSteadfastWebhookBooking({
    consignmentId: "",
    trackingCode: "DUP-TRK",
    invoice: "",
    findByConsignmentId: async () => [],
    findByTrackingCode: async () => [b1, b2],
    findByInvoice: async () => [],
  });
  assert.equal(amb.booking, null);
  assert.equal(amb.matchedBy, "none");
});
