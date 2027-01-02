import { Router } from "express";
import { requirePermission } from "../../middlewares/auth";
import { validateBody, validateQuery } from "../../middlewares/validate";
import * as productsController from "./products.controller";
import {
  bulkStatusBodySchema,
  bulkStockBodySchema,
  categoryCreateBodySchema,
  categoryUpdateBodySchema,
  costBodySchema,
  createProductBodySchema,
  productsQuerySchema,
  restockBodySchema,
  sizeReviewResolveBodySchema,
  stockAdjustmentBodySchema,
  updateProductBodySchema,
  variationBodySchema,
} from "./products.validation";

const router = Router();

router.get(
  "/",
  requirePermission("viewProducts"),
  validateQuery(productsQuerySchema),
  productsController.getProducts,
);
router.post(
  "/",
  requirePermission("manageProduct"),
  validateBody(createProductBodySchema),
  productsController.createProduct,
);
router.post(
  "/bulk-stock",
  requirePermission("adjustStock"),
  validateBody(bulkStockBodySchema),
  productsController.bulkStock,
);
router.post(
  "/bulk-status",
  requirePermission("bulkManage"),
  validateBody(bulkStatusBodySchema),
  productsController.bulkStatus,
);

router.get(
  "/categories",
  requirePermission("viewProducts"),
  productsController.getCategories,
);
router.post(
  "/categories",
  requirePermission("manageCategories"),
  validateBody(categoryCreateBodySchema),
  productsController.createCategory,
);
router.patch(
  "/categories/:id",
  requirePermission("manageCategories"),
  validateBody(categoryUpdateBodySchema),
  productsController.updateCategory,
);
router.delete(
  "/categories/:id",
  requirePermission("deleteCategory"),
  productsController.deleteCategory,
);

router.get(
  "/size-review",
  requirePermission("viewProducts"),
  productsController.getSizeReview,
);
router.patch(
  "/size-review/:id",
  requirePermission("adjustStock"),
  validateBody(sizeReviewResolveBodySchema),
  productsController.resolveSizeReview,
);

router.get(
  "/restock",
  requirePermission("viewProducts"),
  productsController.getRestockCandidates,
);
router.post(
  "/restock",
  requirePermission("courier.scan"),
  validateBody(restockBodySchema),
  productsController.restockItems,
);

router.get(
  "/:id/cost",
  requirePermission("viewProducts"),
  productsController.getProductCost,
);
router.put(
  "/:id/cost",
  requirePermission("manageProduct"),
  validateBody(costBodySchema),
  productsController.updateProductCost,
);

router.get(
  "/:id",
  requirePermission("viewProducts"),
  productsController.getProduct,
);
router.patch(
  "/:id",
  requirePermission("manageProduct"),
  validateBody(updateProductBodySchema),
  productsController.updateProduct,
);
router.delete(
  "/:id",
  requirePermission("deleteProduct"),
  productsController.deleteProduct,
);
router.patch(
  "/:id/stock",
  requirePermission("adjustStock"),
  validateBody(stockAdjustmentBodySchema),
  productsController.updateStock,
);
router.post(
  "/:id/variations",
  requirePermission("manageVariations"),
  validateBody(variationBodySchema),
  productsController.createVariation,
);
router.patch(
  "/:id/variations/:variationId",
  requirePermission("manageVariations"),
  validateBody(variationBodySchema),
  productsController.updateVariation,
);
router.patch(
  "/:id/variations/:variationId/stock",
  requirePermission("adjustStock"),
  validateBody(stockAdjustmentBodySchema),
  productsController.updateVariationStock,
);
router.delete(
  "/:id/variations/:variationId",
  requirePermission("deleteVariation"),
  productsController.deleteVariation,
);

export default router;

