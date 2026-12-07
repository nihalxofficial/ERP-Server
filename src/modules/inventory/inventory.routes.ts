import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import * as inventoryController from "./inventory.controller";

const router = Router();

router.get(
  "/movements",
  requirePermission("viewProducts"),
  inventoryController.getMovements,
);
router.get(
  "/low-stock",
  requirePermission("viewProducts"),
  inventoryController.getLowStock,
);

export default router;
