import { Router } from "express";
import * as permissionsController from "./permissions.controller";

const router = Router();

router.get("/", permissionsController.getPermissions);
router.put("/:role", permissionsController.updateRole);

export default router;