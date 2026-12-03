import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./woocommerce.controller";
import {
  bulkStatusBodySchema,
  bulkStockBodySchema,
  categoryBodySchema,
  noteBodySchema,
  orderBodySchema,
  productBodySchema,
  stockBodySchema,
  variationBodySchema,
} from "./woocommerce.validation";

const router = Router();

router.get("/order-status-totals", asyncHandler(controller.listOrdersTotals));
router.get("/sales-report", asyncHandler(controller.salesReport));
router.get("/recent-orders", asyncHandler(controller.recentOrders));
router.get("/products/categories", asyncHandler(controller.listCategories));
router.post(
  "/products/categories",
  validateBody(categoryBodySchema),
  asyncHandler(controller.createCategory),
);
router.put(
  "/products/categories/:id",
  validateBody(categoryBodySchema),
  asyncHandler(controller.updateCategory),
);
router.delete("/products/categories/:id", asyncHandler(controller.deleteCategory));

router.get("/products/page", asyncHandler(controller.listProductsPage));
router.post("/products/bulk-stock", validateBody(bulkStockBodySchema), asyncHandler(controller.bulkStock));
router.post("/products/bulk-status", validateBody(bulkStatusBodySchema), asyncHandler(controller.bulkStatus));
router.post("/products/restock", asyncHandler(controller.restock));
router.get("/products", asyncHandler(controller.listProducts));
router.post("/products", validateBody(productBodySchema), asyncHandler(controller.createProduct));
router.get("/products/:id/variations", asyncHandler(controller.listVariations));
router.post(
  "/products/:id/variations",
  validateBody(variationBodySchema),
  asyncHandler(controller.createVariation),
);
router.get("/products/:id/variations/:variationId", asyncHandler(controller.getVariation));
router.put(
  "/products/:id/variations/:variationId",
  validateBody(variationBodySchema),
  asyncHandler(controller.updateVariation),
);
router.delete("/products/:id/variations/:variationId", asyncHandler(controller.deleteVariation));
router.post("/products/:id/stock", validateBody(stockBodySchema), asyncHandler(controller.updateStock));
router.get("/products/:id", asyncHandler(controller.getProduct));
router.put("/products/:id", asyncHandler(controller.updateProduct));
router.delete("/products/:id", asyncHandler(controller.deleteProduct));

router.get("/orders/page", asyncHandler(controller.listOrders));
router.post("/orders", validateBody(orderBodySchema), asyncHandler(controller.createOrder));
router.get("/orders/:id/notes", asyncHandler(controller.listOrderNotes));
router.post("/orders/:id/notes", validateBody(noteBodySchema), asyncHandler(controller.createOrderNote));
router.put("/orders/:id/meta", asyncHandler(controller.updateOrderMeta));
router.get("/orders/:id", asyncHandler(controller.getOrder));
router.put("/orders/:id", asyncHandler(controller.updateOrder));
router.delete("/orders/:id", asyncHandler(controller.deleteOrder));

export default router;