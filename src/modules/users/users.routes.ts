import { Router } from "express";
import { requirePermission, requireRole } from "../../middlewares/auth";
import * as usersController from "./users.controller";

const router = Router();

router.get("/", requirePermission("viewDashboard"), usersController.listUsers);
router.patch(
  "/:id/role",
  requireRole("admin"),
  usersController.updateUserRole,
);
router.patch(
  "/:id",
  requireRole("admin"),
  usersController.updateUserDetails,
);

router.get(
  "/attendance",
  requirePermission("viewDashboard"),
  usersController.getAttendance,
);
router.get(
  "/assignable",
  requirePermission("viewOrders"),
  usersController.getAssignableEmployees,
);
router.get(
  "/attendance/export",
  requirePermission("viewDashboard"),
  usersController.exportAttendance,
);
router.post(
  "/attendance/check-in",
  requirePermission("viewDashboard"),
  usersController.createCheckIn,
);
router.post(
  "/attendance/check-out",
  requirePermission("viewDashboard"),
  usersController.createCheckOut,
);

router.get(
  "/tasks",
  requirePermission("viewDashboard"),
  usersController.getTasks,
);
router.post(
  "/tasks",
  requireRole("admin"),
  usersController.createTask,
);
router.patch(
  "/tasks/:id/status",
  requirePermission("viewDashboard"),
  usersController.updateTask,
);

export default router;
