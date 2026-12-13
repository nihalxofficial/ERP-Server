import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as scansController from "./scans.controller";
import { scanBodySchema } from "./scans.validation";

const router = Router();

router.post(
  "/",
  requirePermission("courier.scan"),
  validateBody(scanBodySchema),
  scansController.scan,
);
router.get(
  "/history",
  requirePermission("courier.scan"),
  scansController.history,
);

export default router;

