import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody } from "../../middlewares/validate";
import * as inventoryController from "./inventory.controller";
import { createMovementSchema } from "./inventory.validation";

const router = Router();

router.get(
  "/movements",
  requirePermission("viewProducts"),
  inventoryController.getMovements,
);
router.post(
  "/movements",
  requirePermission("adjustStock"),
  validateBody(createMovementSchema),
  inventoryController.createMovement,
);
router.get(
  "/low-stock",
  requirePermission("viewProducts"),
  inventoryController.getLowStock,
);

export default router;
