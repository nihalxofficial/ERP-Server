import { Request, Response } from "express";
import { createAppError } from "../../middlewares/errorHandler";
import { success } from "../../utils/apiResponse";
import type {
  OrderCreateInput,
  OrderNoteInput,
  OrderUpdateInput,
  ProductBulkStatusInput,
  ProductBulkStockInput,
  ProductCategoryCreateInput,
  ProductCategoryUpdateInput,
  ProductCreateInput,
  ProductStockAdjustmentInput,
  ProductUpdateInput,
  ProductVariationInput,
} from "../../types";
import { woocommerceService as service } from "./woocommerce.service";

const id = (req: Request, key = "id") => {
  const value = Number(req.params[key]);
  if (!Number.isInteger(value) || value <= 0) {
    throw createAppError(`Invalid ${key}.`, 400);
  }
  return value;
};

export const listOrdersTotals = async (_req: Request, res: Response) => {
  success(res, await service.getOrderStatusTotals());
};

export const salesReport = async (req: Request, res: Response) => {
  success(
    res,
    await service.getSalesReport(
      String(req.query.dateMin ?? ""),
      String(req.query.dateMax ?? ""),
    ),
  );
};

export const recentOrders = async (req: Request, res: Response) => {
  success(
    res,
    await service.getRecentOrders(
      String(req.query.afterDate ?? ""),
      Number(req.query.maxPages) || 5,
    ),
  );
};

export const listOrders = async (req: Request, res: Response) => {
  success(
    res,
    await service.getOrdersPage({
      page: Number(req.query.page) || 1,
      perPage: Number(req.query.perPage) || 20,
      status: req.query.status as string | undefined,
      search: req.query.search as string | undefined,
      after: req.query.after as string | undefined,
      before: req.query.before as string | undefined,
      orderby: req.query.orderby as string | undefined,
      order: req.query.order as "asc" | "desc" | undefined,
    }),
  );
};

export const getOrder = async (req: Request, res: Response) => {
  success(res, await service.getOrderById(id(req)));
};

export const createOrder = async (req: Request, res: Response) => {
  success(res, await service.createOrder(req.body as OrderCreateInput), 201);
};

export const updateOrder = async (req: Request, res: Response) => {
  success(res, await service.updateOrder(id(req), req.body as OrderUpdateInput));
};

export const deleteOrder = async (req: Request, res: Response) => {
  success(res, await service.deleteOrder(id(req)));
};

export const updateOrderMeta = async (req: Request, res: Response) => {
  success(
    res,
    await service.updateOrderMeta(
      id(req),
      req.body.meta ?? req.body.meta_data ?? [],
    ),
  );
};

export const listOrderNotes = async (req: Request, res: Response) => {
  success(res, await service.getOrderNotes(id(req)));
};

export const createOrderNote = async (req: Request, res: Response) => {
  success(res, await service.createOrderNote(id(req), req.body as OrderNoteInput), 201);
};

export const listProducts = async (req: Request, res: Response) => {
  success(res, await service.getProducts(Number(req.query.maxPages) || 5));
};

export const listProductsPage = async (req: Request, res: Response) => {
  success(
    res,
    await service.getProductsPage({
      page: Number(req.query.page) || 1,
      perPage: Number(req.query.perPage) || 20,
      search: req.query.search as string | undefined,
      stockStatus: req.query.stockStatus as "instock" | "outofstock" | undefined,
      productType: req.query.productType as "simple" | "variable" | undefined,
      orderby: (req.query.orderby as "date" | "title" | "price") || "date",
      order: (req.query.order as "asc" | "desc") || "desc",
    }),
  );
};

export const getProduct = async (req: Request, res: Response) => {
  success(res, await service.getProductById(id(req)));
};

export const listVariations = async (req: Request, res: Response) => {
  success(res, await service.getProductVariations(id(req)));
};

export const getVariation = async (req: Request, res: Response) => {
  success(res, await service.getProductVariationById(id(req), id(req, "variationId")));
};

export const createProduct = async (req: Request, res: Response) => {
  success(res, await service.createProduct(req.body as ProductCreateInput), 201);
};

export const updateProduct = async (req: Request, res: Response) => {
  success(res, await service.updateProduct(id(req), req.body as ProductUpdateInput));
};

export const deleteProduct = async (req: Request, res: Response) => {
  success(res, await service.deleteProduct(id(req)));
};

export const createVariation = async (req: Request, res: Response) => {
  success(
    res,
    await service.createProductVariation(id(req), req.body as ProductVariationInput),
    201,
  );
};

export const updateVariation = async (req: Request, res: Response) => {
  success(
    res,
    await service.updateProductVariation(
      id(req),
      id(req, "variationId"),
      req.body as ProductVariationInput,
    ),
  );
};

export const deleteVariation = async (req: Request, res: Response) => {
  success(res, await service.deleteProductVariation(id(req), id(req, "variationId")));
};

export const updateStock = async (req: Request, res: Response) => {
  const productId = id(req);
  const input = req.body as ProductStockAdjustmentInput;

  if (input.variationId) {
    success(res, await service.updateProductVariationStock(productId, input.variationId, input));
    return;
  }

  success(res, await service.updateProductStock(productId, input));
};

export const bulkStock = async (req: Request, res: Response) => {
  success(res, await service.bulkUpdateProductStock(req.body as ProductBulkStockInput));
};

export const bulkStatus = async (req: Request, res: Response) => {
  const input = req.body as ProductBulkStatusInput;
  success(res, await service.bulkUpdateProductStatus(input.ids, input.status));
};

export const listCategories = async (_req: Request, res: Response) => {
  success(res, await service.getProductCategories());
};

export const createCategory = async (req: Request, res: Response) => {
  success(
    res,
    await service.createProductCategory(req.body as ProductCategoryCreateInput),
    201,
  );
};

export const updateCategory = async (req: Request, res: Response) => {
  success(
    res,
    await service.updateProductCategory(id(req), req.body as ProductCategoryUpdateInput),
  );
};

export const deleteCategory = async (req: Request, res: Response) => {
  success(res, await service.deleteProductCategory(id(req)));
};

export const restock = async (req: Request, res: Response) => {
  success(res, await service.restoreProductStocks(req.body.items ?? []));
};