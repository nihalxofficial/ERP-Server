import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as settingsController from "./settings.controller";
import { updateSettingsSchema } from "./settings.validation";

const router = Router();

router.get(
  "/",
  requirePermission("managePermissions"),
  settingsController.getSettings,
);
router.get(
  "/currency",
  requirePermission("viewDashboard"),
  settingsController.getCurrency,
);
router.patch(
  "/",
  requirePermission("managePermissions"),
  validateBody(updateSettingsSchema),
  settingsController.updateSettings,
);

export default router;
