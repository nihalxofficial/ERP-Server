import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import * as notificationsController from "./notifications.controller";

const router = Router();

router.get(
  "/",
  requirePermission("viewDashboard"),
  notificationsController.getNotifications,
);
router.get(
  "/count",
  requirePermission("viewDashboard"),
  notificationsController.getCount,
);
router.patch(
  "/:id/read",
  requirePermission("viewDashboard"),
  notificationsController.markRead,
);
router.post(
  "/read-all",
  requirePermission("viewDashboard"),
  notificationsController.markAllRead,
);

export default router;