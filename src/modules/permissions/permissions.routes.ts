import { Router } from "express";
import { requireRole } from "../../middlewares/auth";
import * as permissionsController from "./permissions.controller";

const router = Router();

router.get(
  "/users",
  requireRole("admin"),
  permissionsController.listUsers,
);
router.put(
  "/users/:userId",
  requireRole("admin"),
  permissionsController.updateUser,
);

export default router;
