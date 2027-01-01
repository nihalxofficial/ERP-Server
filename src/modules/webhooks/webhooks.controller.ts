import type { Request } from "express";
import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as webhooksService from "./webhooks.service";
import { prisma } from "../../prisma";

export const wooWebhook = asyncHandler(async (req, res) => {
  const rawReq = req as Request & { rawBody?: string };
  const rawBody =
    rawReq.rawBody ??
    (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
const signature = String(req.headers["x-wc-webhook-signature"] ?? "");
  const topic = String(req.headers["x-wc-webhook-topic"] ?? "order.updated");
  const deliveryId = String(
    req.headers["x-wc-webhook-delivery-id"] ?? "",
  );
  const source = String(req.headers["x-wc-webhook-source"] ?? "");

  try {
    const data = await webhooksService.handleWooWebhook(
      rawBody,
      signature,
      topic,
      deliveryId,
      source,
    );
    success(res, data);
  } catch (error) {
    await prisma.activityLog.create({
      data: {
        actor: "System",
        action: "Woo webhook failed",
        entity: "order",
        meta: {
          topic,
          message: error instanceof Error ? error.message : "Webhook failed",
        },
      },
    });
    throw error;
  }
});

export const steadfastWebhook = asyncHandler(async (req, res) => {
  const rawReq = req as Request & { rawBody?: string };
  const rawBody =
    rawReq.rawBody ??
    (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
  const signature = String(req.headers["x-signature"] ?? "");
  const authorization = String(req.headers.authorization ?? "");
  const idempotencyKey = String(req.headers["idempotency-key"] ?? "");

  try {
    const data = await webhooksService.handleSteadfastWebhook(
      rawBody,
      signature,
      idempotencyKey,
      authorization,
    );
    success(res, data);
  } catch (error) {
    await prisma.activityLog.create({
      data: {
        actor: "System",
        action: "SteadFast webhook failed",
        entity: "courier",
        meta: {
          message: error instanceof Error ? error.message : "Webhook failed",
        },
      },
    });
    throw error;
  }
});
