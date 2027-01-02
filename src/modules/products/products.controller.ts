import { createAppError } from "../../middlewares/errorHandler";
import asyncHandler from "../../utils/asyncHandler";
import { success } from "../../utils/apiResponse";
import * as productsService from "./products.service";
import * as orderStockService from "./order-stock.service";
import type { ProductListFilters } from "../../types";

function parseId(raw: string, label = "id"): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw createAppError(`Invalid ${label}.`, 400);
  }
  return id;
}

export const getProducts = asyncHandler(async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const filters: ProductListFilters = {
    q: String(q.q ?? ""),
    page: Number(q.page) || 1,
    stock: (q.stock as ProductListFilters["stock"]) ?? "all",
    type: (q.type as ProductListFilters["type"]) ?? "all",
    sort: (q.sort as ProductListFilters["sort"]) ?? "date-desc",
  };
  const data = await productsService.getProductsPageData(filters);
  success(res, data);
});

export const createProduct = asyncHandler(async (req, res) => {
  const data = await productsService.createProduct(req.body);
  success(res, data, 201);
});

export const bulkStock = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await productsService.bulkUpdateProductStock(req.body, actor);
  success(res, data);
});

export const bulkStatus = asyncHandler(async (req, res) => {
  const { ids, status } = req.body;
  const data = await productsService.bulkUpdateProductStatus(ids, status);
  success(res, data);
});

export const getCategories = asyncHandler(async (_req, res) => {
  const data = await productsService.listCategories();
  success(res, data);
});

export const createCategory = asyncHandler(async (req, res) => {
  const data = await productsService.createProductCategory(req.body);
  success(res, data, 201);
});

export const updateCategory = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "category id");
  const data = await productsService.updateProductCategory(id, req.body);
  success(res, data);
});

export const deleteCategory = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "category id");
  const data = await productsService.deleteProductCategory(id);
  success(res, data);
});

export const getSizeReview = asyncHandler(async (req, res) => {
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await orderStockService.listSizeReviewLines({
    id: actor?.id,
    role: actor?.role,
  });
  success(res, { items: data });
});

export const resolveSizeReview = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "size review id");
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await orderStockService.resolveSizeReviewLine(id, {
    size: String(req.body.size ?? ""),
    actorName: actor?.name,
    actorId: actor?.id,
    actorRole: actor?.role,
  });
  success(res, data);
});

export const getRestockCandidates = asyncHandler(async (_req, res) => {
  const data = await productsService.getReturnRestockCandidates();
  success(res, data);
});

export const restockItems = asyncHandler(async (req, res) => {
  const data = await productsService.restoreProductStocks(req.body.items);
  success(res, data);
});

export const getProduct = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const data = await productsService.getProductDetail(id);
  success(res, data);
});

export const updateProduct = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await productsService.updateProduct(id, req.body, actor);
  success(res, data);
});

export const deleteProduct = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const data = await productsService.deleteProduct(id);
  success(res, data);
});

export const updateStock = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await productsService.updateProductStock(id, req.body, actor);
  success(res, data);
});

export const createVariation = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const data = await productsService.createProductVariation(id, req.body);
  success(res, data, 201);
});

export const updateVariation = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const variationId = parseId(String(req.params.variationId), "variation id");
  const data = await productsService.updateProductVariation(
    id,
    variationId,
    req.body,
  );
  success(res, data);
});

export const updateVariationStock = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const variationId = parseId(String(req.params.variationId), "variation id");
  const actor = (req as import("../../middlewares/auth").AuthenticatedRequest)
    .user;
  const data = await productsService.updateProductVariationStock(
    id,
    variationId,
    req.body,
    actor,
  );
  success(res, data);
});

export const deleteVariation = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const variationId = parseId(String(req.params.variationId), "variation id");
  const data = await productsService.deleteProductVariation(id, variationId);
  success(res, data);
});

export const getProductCost = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const data = await productsService.getProductCost(id);
  success(res, data);
});

export const updateProductCost = asyncHandler(async (req, res) => {
  const id = parseId(String(req.params.id), "product id");
  const cost = Number(req.body.cost);
  if (!Number.isFinite(cost) || cost < 0) {
    throw createAppError("Invalid cost.", 422);
  }
  const data = await productsService.saveProductCost(id, cost, req.body.note);
  success(res, data);
});