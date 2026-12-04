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

export default router;
