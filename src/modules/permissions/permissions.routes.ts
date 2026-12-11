import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import * as permissionsController from "./permissions.controller";

const router = Router();

router.get(
  "/users",
  requirePermission("managePermissions"),
  permissionsController.listUsers,
);
router.put(
  "/users/:userId",
  requirePermission("managePermissions"),
  permissionsController.updateUser,
);

export default router;
