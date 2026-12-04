import { Router } from "express";
import * as webhooksController from "./webhooks.controller";

const router = Router();

router.post("/woo", webhooksController.wooWebhook);

export default router;
