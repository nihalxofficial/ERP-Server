import { Router } from "express";
import * as webhooksController from "./webhooks.controller";

const router = Router();

router.post("/woo", webhooksController.wooWebhook);
router.post("/steadfast", webhooksController.steadfastWebhook);

export default router;
