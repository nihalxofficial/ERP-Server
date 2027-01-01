import { Router } from "express";
import {
  steadfastWebhookLimiter,
  wooWebhookLimiter,
} from "../../middlewares/rateLimiters";
import * as webhooksController from "./webhooks.controller";

const router = Router();

router.post("/woo", wooWebhookLimiter, webhooksController.wooWebhook);
router.post(
  "/steadfast",
  steadfastWebhookLimiter,
  webhooksController.steadfastWebhook,
);

export default router;
