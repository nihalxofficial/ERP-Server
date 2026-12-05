import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody, validateQuery } from "../../middlewares/validate";
import * as ordersController from "./orders.controller";
import {
  bulkOrderBodySchema,
  createOrderBodySchema,
  orderNoteBodySchema,
  ordersQuerySchema,
  updateOrderBodySchema,
} from "./orders.validation";

const router = Router();

router.get(
  "/",
  requirePermission("viewOrders"),
  validateQuery(ordersQuerySchema),
  ordersController.getOrders,
);
router.get(
  "/products",
  requirePermission("viewOrders"),
  ordersController.getOrderProducts,
);
router.post(
  "/",
  requirePermission("manageOrder"),
  validateBody(createOrderBodySchema),
  ordersController.createOrder,
);
router.post(
  "/bulk",
  requirePermission("bulkManage"),
  validateBody(bulkOrderBodySchema),
  ordersController.bulkUpdate,
);
router.get("/:id", requirePermission("viewOrders"), ordersController.getOrder);
router.patch(
  "/:id",
  requirePermission("manageOrder"),
  validateBody(updateOrderBodySchema),
  ordersController.updateOrder,
);
router.delete(
  "/:id",
  requirePermission("deleteOrder"),
  ordersController.deleteOrder,
);
router.post(
  "/:id/notes",
  requirePermission("manageOrder"),
  validateBody(orderNoteBodySchema),
  ordersController.createOrderNote,
);
router.get(
  "/:id/assignments",
  requirePermission("viewOrders"),
  ordersController.getAssignments,
);
router.post(
  "/:id/assignments",
  requirePermission("manageOrder"),
  ordersController.createAssignment,
);
router.patch(
  "/:id/assignments/:assignmentId",
  requirePermission("manageOrder"),
  ordersController.updateAssignment,
);
router.delete(
  "/:id/assignments/:assignmentId",
  requirePermission("manageOrder"),
  ordersController.deleteAssignment,
);
router.get(
  "/:id/activity",
  requirePermission("viewOrders"),
  ordersController.getActivity,
);

export default router;
