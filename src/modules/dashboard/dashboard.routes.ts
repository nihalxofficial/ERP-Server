import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as dashboardController from "./dashboard.controller";
import {
  dashboardQuerySchema,
  dashboardRangeQuerySchema,
} from "./dashboard.validation";

const router = Router();

router.get(
  "/",
  validateQuery(dashboardQuerySchema),
  dashboardController.getDashboard,
);
router.get(
  "/woo",
  validateQuery(dashboardRangeQuerySchema),
  dashboardController.getWooRange,
);
router.get(
  "/steadfast",
  validateQuery(dashboardRangeQuerySchema),
  dashboardController.getSteadfastRange,
);

export default router;
