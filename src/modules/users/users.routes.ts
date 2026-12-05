import { Router } from "express";
import * as usersController from "./users.controller";

const router = Router();

router.get("/", usersController.listUsers);
router.patch("/:id/role", usersController.updateUserRole);

export default router;
router.patch("/:id", usersController.updateUserDetails);
router.get("/attendance", usersController.getAttendance);
router.post("/attendance/check-in", usersController.createCheckIn);
router.post("/attendance/check-out", usersController.createCheckOut);
router.get("/tasks", usersController.getTasks);
router.post("/tasks", usersController.createTask);
router.patch("/tasks/:id/status", usersController.updateTask);
