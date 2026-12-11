import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody, validateQuery } from "../../middlewares/validate";
import * as ordersController from "./orders.controller";
import {
  bulkOrderBodySchema,
  orderNoteBodySchema,
  ordersQuerySchema,
  refundOrderBodySchema,
  updateOrderBodySchema,
} from "./orders.validation";

const router = Router();

router.get(
  "/",
  requirePermission("viewOrders"),
  validateQuery(ordersQuerySchema),
  ordersController.getOrders,
);
router.post(
  "/bulk",
  requirePermission("bulkManage"),
  validateBody(bulkOrderBodySchema),
  ordersController.bulkUpdate,
);
router.post(
  "/bulk-assign",
  requirePermission("manageOrder"),
  ordersController.bulkAssign,
);
router.get(
  "/assignments/mine",
  requirePermission("viewOrders"),
  ordersController.getMyAssignments,
);
router.get(
  "/assignments",
  requirePermission("manageEmployees"),
  ordersController.getAllAssignments,
);
router.get("/:id", requirePermission("viewOrders"), ordersController.getOrder);
router.patch(
  "/:id",
  requirePermission("manageOrder"),
  validateBody(updateOrderBodySchema),
  ordersController.updateOrder,
);

router.post(
  "/:id/notes",
  requirePermission("manageOrder"),
  validateBody(orderNoteBodySchema),
  ordersController.createOrderNote,
);
router.post(
  "/:id/refund",
  requirePermission("manageOrder"),
  validateBody(refundOrderBodySchema),
  ordersController.refundOrder,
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
router.get(
  "/:id/timeline",
  requirePermission("viewOrders"),
  ordersController.getTimeline,
);

export default router;
