import { Router } from "express";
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
  stockAdjustmentBodySchema,
  updateProductBodySchema,
  variationBodySchema,
} from "./products.validation";

const router = Router();

router.get(
  "/",
  validateQuery(productsQuerySchema),
  productsController.getProducts,
);
router.post(
  "/",
  validateBody(createProductBodySchema),
  productsController.createProduct,
);
router.post(
  "/bulk-stock",
  validateBody(bulkStockBodySchema),
  productsController.bulkStock,
);
router.post(
  "/bulk-status",
  validateBody(bulkStatusBodySchema),
  productsController.bulkStatus,
);

router.get("/categories", productsController.getCategories);
router.post(
  "/categories",
  validateBody(categoryCreateBodySchema),
  productsController.createCategory,
);
router.patch(
  "/categories/:id",
  validateBody(categoryUpdateBodySchema),
  productsController.updateCategory,
);
router.delete("/categories/:id", productsController.deleteCategory);

router.get("/restock", productsController.getRestockCandidates);
router.post(
  "/restock",
  validateBody(restockBodySchema),
  productsController.restockItems,
);

router.get("/:id/cost", productsController.getProductCost);
router.put(
  "/:id/cost",
  validateBody(costBodySchema),
  productsController.updateProductCost,
);

router.get("/:id", productsController.getProduct);
router.patch(
  "/:id",
  validateBody(updateProductBodySchema),
  productsController.updateProduct,
);
router.delete("/:id", productsController.deleteProduct);
router.patch(
  "/:id/stock",
  validateBody(stockAdjustmentBodySchema),
  productsController.updateStock,
);
router.post(
  "/:id/variations",
  validateBody(variationBodySchema),
  productsController.createVariation,
);
router.patch(
  "/:id/variations/:variationId",
  validateBody(variationBodySchema),
  productsController.updateVariation,
);
router.patch(
  "/:id/variations/:variationId/stock",
  validateBody(stockAdjustmentBodySchema),
  productsController.updateVariationStock,
);
router.delete(
  "/:id/variations/:variationId",
  productsController.deleteVariation,
);

export default router;
