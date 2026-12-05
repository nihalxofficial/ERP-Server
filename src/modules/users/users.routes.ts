import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import * as usersController from "./users.controller";

const router = Router();

router.get("/", requirePermission("manageEmployees"), usersController.listUsers);
router.patch(
  "/:id/role",
  requirePermission("manageEmployees"),
  usersController.updateUserRole,
);
router.patch(
  "/:id",
  requirePermission("manageEmployees"),
  usersController.updateUserDetails,
);

router.get(
  "/attendance",
  requirePermission("viewDashboard"),
  usersController.getAttendance,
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
  requirePermission("manageEmployees"),
  usersController.createTask,
);
router.patch(
  "/tasks/:id/status",
  requirePermission("viewDashboard"),
  usersController.updateTask,
);

export default router;
