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
router.post(
  "/assign",
  requirePermission("manageOrder"),
  customersController.assignCustomer,
);
router.post(
  "/assign/bulk",
  requirePermission("manageOrder"),
  customersController.bulkAssignCustomers,
);
router.get(
  "/assignments/page",
  requirePermission("viewOrders"),
  customersController.getCustomerAssignmentsPage,
);
router.get(
  "/assignments",
  requirePermission("viewOrders"),
  customersController.getCustomerAssignments,
);
router.patch(
  "/assignments/:id",
  requirePermission("viewOrders"),
  customersController.updateCustomerAssignment,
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
