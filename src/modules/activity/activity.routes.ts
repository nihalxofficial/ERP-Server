import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as activityController from "./activity.controller";
import { activityQuerySchema } from "./activity.validation";

const router = Router();

router.get(
  "/",
  validateQuery(activityQuerySchema),
  activityController.getActivityLogs,
);

export default router;
