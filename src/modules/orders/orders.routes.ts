import { Router } from "express";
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

router.get("/", validateQuery(ordersQuerySchema), ordersController.getOrders);
router.get("/products", ordersController.getOrderProducts);
router.post(
  "/",
  validateBody(createOrderBodySchema),
  ordersController.createOrder,
);
router.post(
  "/bulk",
  validateBody(bulkOrderBodySchema),
  ordersController.bulkUpdate,
);
router.get("/:id", ordersController.getOrder);
router.patch(
  "/:id",
  validateBody(updateOrderBodySchema),
  ordersController.updateOrder,
);
router.delete("/:id", ordersController.deleteOrder);
router.post(
  "/:id/notes",
  validateBody(orderNoteBodySchema),
  ordersController.createOrderNote,
);
router.get("/:id/assignments", ordersController.getAssignments);
router.post("/:id/assignments", ordersController.createAssignment);
router.patch(
  "/:id/assignments/:assignmentId",
  ordersController.updateAssignment,
);
router.delete(
  "/:id/assignments/:assignmentId",
  ordersController.deleteAssignment,
);
router.get("/:id/activity", ordersController.getActivity);

export default router;
