import { Router } from "express";
import { requirePermission, requireRole } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as settingsController from "./settings.controller";
import { updateSettingsSchema } from "./settings.validation";

const router = Router();

router.get(
  "/",
  requireRole("admin"),
  settingsController.getSettings,
);
router.get(
  "/currency",
  requirePermission("viewDashboard"),
  settingsController.getCurrency,
);
router.patch(
  "/",
  requireRole("admin"),
  validateBody(updateSettingsSchema),
  settingsController.updateSettings,
);

export default router;
