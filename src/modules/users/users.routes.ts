import { Router } from "express";
import { requirePermission, requireRole } from "../../middlewares/auth";
import * as usersController from "./users.controller";

const router = Router();

router.get("/", usersController.listUsers);
router.patch("/me", usersController.updateOwnProfile);
router.delete("/:id", requireRole("admin"), usersController.deleteUser);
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

router.get("/attendance", usersController.getAttendance);
router.get(
  "/assignable",
  requirePermission("viewOrders"),
  usersController.getAssignableEmployees,
);
router.get("/attendance/export", usersController.exportAttendance);
router.post("/attendance/check-in", usersController.createCheckIn);
router.post("/attendance/check-out", usersController.createCheckOut);

router.get("/tasks", usersController.getTasks);
router.post(
  "/tasks",
  requireRole("admin"),
  usersController.createTask,
);
router.patch("/tasks/:id/status", usersController.updateTask);

export default router;
