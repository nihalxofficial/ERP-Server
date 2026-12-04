import { Router } from "express";
import { validateQuery } from "../../middlewares/validate";
import * as customersController from "./customers.controller";
import { customersQuerySchema } from "./customers.validation";

const router = Router();

router.get(
  "/",
  validateQuery(customersQuerySchema),
  customersController.getCustomers,
);
router.get("/:id", customersController.getCustomer);

export default router;
