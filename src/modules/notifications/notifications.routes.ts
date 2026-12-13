import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import * as notificationsController from "./notifications.controller";

const router = Router();

router.get(
  "/",
  requirePermission("notifications.view"),
  notificationsController.getNotifications,
);
router.get(
  "/count",
  requirePermission("notifications.view"),
  notificationsController.getCount,
);
router.patch(
  "/:id/read",
  requirePermission("notifications.view"),
  notificationsController.markRead,
);
router.post(
  "/read-all",
  requirePermission("notifications.view"),
  notificationsController.markAllRead,
);

export default router;
