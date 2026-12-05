import { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as inventoryController from "./inventory.controller";
import { createMovementSchema } from "./inventory.validation";

const router = Router();

router.get("/movements", inventoryController.getMovements);
router.post(
  "/movements",
  validateBody(createMovementSchema),
  inventoryController.createMovement,
);
router.get("/low-stock", inventoryController.getLowStock);

export default router;
