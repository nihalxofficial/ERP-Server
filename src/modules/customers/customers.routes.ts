import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateQuery } from "../../middlewares/validate";
import * as customersController from "./customers.controller";
import { customersQuerySchema } from "./customers.validation";

const router = Router();

router.get(
  "/",
  requirePermission("viewCustomers"),
  validateQuery(customersQuerySchema),
  customersController.getCustomers,
);
router.get(
  "/:id",
  requirePermission("viewCustomers"),
  customersController.getCustomer,
);
router.get(
  "/:id/notes",
  requirePermission("viewCustomers"),
  customersController.getNotes,
);
router.post(
  "/:id/notes",
  requirePermission("viewCustomers"),
  customersController.createNote,
);
router.delete(
  "/:id/notes/:noteId",
  requirePermission("viewCustomers"),
  customersController.deleteNote,
);

export default router;
