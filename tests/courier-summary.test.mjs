import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  classifyBookingState,
} = require("../dist/modules/courier/courier-status.js");
const {
  aggregateCourierBookings,
} = require("../dist/modules/courier/courier-summary.js");

function booking(overrides) {
  return {
    id: 1,
    storeId: 1,
    orderId: 100,
    invoice: "INV-1",
    consignmentId: "CID-1",
    trackingCode: "TRK-1",
    recipientName: "Test User",
    recipientPhone: "01700000000",
    recipientAddress: "Dhaka",
    codAmount: 1000,
    status: "booked",
    lastStatus: "delivered",
    returnReason: null,
    requestedAt: null,
    lastSyncedAt: new Date("2027-01-01T08:00:00Z"),
    createdAt: new Date("2027-01-01T06:00:00Z"),
    ...overrides,
  };
}

test("classifyBookingState maps every status consistently", () => {
  assert.equal(classifyBookingState(booking({ status: "manual_link" })).bucket, "manual_link");
  assert.equal(classifyBookingState(booking({ lastStatus: "delivered" })).bucket, "delivered");
  assert.equal(classifyBookingState(booking({ lastStatus: "cancelled" })).bucket, "cancelled");
  assert.equal(classifyBookingState(booking({ lastStatus: "hold" })).bucket, "hold");
  assert.equal(classifyBookingState(booking({ lastStatus: "exceptional" })).bucket, "exceptional");
  assert.equal(classifyBookingState(booking({ lastStatus: "delivered_approval_pending" })).bucket, "cod_processing");
  assert.equal(classifyBookingState(booking({ lastStatus: "partial_delivered" })).bucket, "cod_processing");
  assert.equal(classifyBookingState(booking({ lastStatus: "in_review" })).bucket, "in_review");
  assert.equal(classifyBookingState(booking({ lastStatus: "pending" })).bucket, "delivery_processing");
  assert.equal(classifyBookingState(booking({ lastStatus: "pending" })).isPending, true);
  assert.equal(classifyBookingState(booking({ lastStatus: "cancelled_return_proccessing" })).bucket, "return_requests");
  assert.equal(classifyBookingState(booking({ lastStatus: "cancelled_return_received" })).bucket, "delivery_processing");
});

test("two stores' summaries add up exactly to combined total", () => {
  const all = [
    booking({ id: 1, storeId: 1, codAmount: 1000, lastStatus: "delivered" }),
    booking({ id: 2, storeId: 1, codAmount: 500, lastStatus: "cancelled" }),
    booking({ id: 3, storeId: 1, codAmount: 700, lastStatus: "pending" }),
    booking({ id: 4, storeId: 2, codAmount: 1200, lastStatus: "delivered" }),
    booking({ id: 5, storeId: 2, codAmount: 800, lastStatus: "partial_delivered" }),
    booking({ id: 6, storeId: 2, codAmount: 400, lastStatus: "hold" }),
  ];

  const s1 = aggregateCourierBookings(
    all.filter((b) => b.storeId === 1),
    { storeId: 1 },
  );
  const s2 = aggregateCourierBookings(
    all.filter((b) => b.storeId === 2),
    { storeId: 2 },
  );
  const combined = aggregateCourierBookings(all, { storeId: null });

  assert.equal(s1.dateBasis, "booking_date");
  assert.equal(s1.total + s2.total, combined.total);
  assert.equal(s1.totalCod + s2.totalCod, combined.totalCod);
  assert.equal(s1.delivered + s2.delivered, combined.delivered);
  assert.equal(s1.cancelled + s2.cancelled, combined.cancelled);
  assert.equal(s1.partial + s2.partial, combined.partial);
  assert.equal(s1.codInTransit + s2.codInTransit, combined.codInTransit);
  assert.equal(s1.successRate, 50);
  assert.equal(s1.cancelRate, 50);
  assert.equal(s2.successRate, 50);
  assert.equal(s2.cancelRate, 0);
  assert.ok(combined.dailySeries.length >= 1);
  assert.ok(combined.monthlySeries.length >= 1);
  assert.equal(combined.latestParcels.length, 6);
});
