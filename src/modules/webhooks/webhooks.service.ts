import { createHmac, timingSafeEqual } from "node:crypto";
import { getWooCommerceWebhookSecret } from "../../config/env";
import { createAppError } from "../../middlewares/errorHandler";
import {
  bookSteadfastForOrder,
  recordParcelHistory,
} from "../courier/courier.service";
import type { WooOrder } from "../../types";

function validSignature(payload: string, signature: string, secret: string) {
  const expected = createHmac("sha256", secret)
    .update(payload)
    .digest("base64");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);

  return left.length === right.length && timingSafeEqual(left, right);
}

export async function handleWooWebhook(
  rawBody: string,
  signature: string,
  topic: string,
) {
  const secret = getWooCommerceWebhookSecret();
  if (!secret) {
    throw createAppError("WOOCOMMERCE_WEBHOOK_SECRET is not configured.", 503);
  }

  if (!signature || !validSignature(rawBody, signature, secret)) {
    throw createAppError("Invalid webhook signature.", 401);
  }

  let order: WooOrder;
  try {
    order = JSON.parse(rawBody) as WooOrder;
  } catch {
    throw createAppError("Invalid JSON body.", 400);
  }

  if (!["order.created", "order.updated", "order.deleted"].includes(topic)) {
    return { received: true, ignored: true };
  }

  let booking: { booked: boolean; consignmentId?: string; reason?: string } = {
    booked: false,
    reason: "Order is not confirmed.",
  };

  if (topic !== "order.deleted") {
    await recordParcelHistory(order).catch(() => null);
  }

  if (topic !== "order.deleted" && order.status === "processing") {
    try {
      booking = await bookSteadfastForOrder(order);
    } catch (error) {
      booking = {
        booked: false,
        reason:
          error instanceof Error ? error.message : "SteadFast booking failed.",
      };
    }
  }

  return { received: true, booking };
}
