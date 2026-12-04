import type { Request } from "express";
import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as webhooksService from "./webhooks.service";

export const wooWebhook = asyncHandler(async (req, res) => {
  const rawReq = req as Request & { rawBody?: string };
  const rawBody =
    rawReq.rawBody ??
    (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
  const signature = String(req.headers["x-wc-webhook-signature"] ?? "");
  const topic = String(req.headers["x-wc-webhook-topic"] ?? "order.updated");

  const data = await webhooksService.handleWooWebhook(rawBody, signature, topic);
  success(res, data);
});
