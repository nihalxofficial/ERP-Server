import { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as settingsController from "./settings.controller";
import { updateSettingsSchema } from "./settings.validation";

const router = Router();

router.get("/", settingsController.getSettings);
router.patch(
  "/",
  validateBody(updateSettingsSchema),
  settingsController.updateSettings,
);

export default router;
