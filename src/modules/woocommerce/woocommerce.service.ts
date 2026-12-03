export {
  getOrderStatusTotals,
  getSalesReport,
  getRecentOrders,
  getProducts,
  getProductsPage,
  getProductById,
  getProductVariations,
  getProductVariationById,
  getProductCategories,
  getOrdersPage,
  getOrderById,
  getOrderNotes,
} from "../../utils/woocommerce";

import { wooWrite } from "../../utils/woocommerce";
import type {
  OrderCreateInput,
  OrderNoteInput,
  OrderUpdateInput,
  WooOrder,
  WooOrderNote,
} from "../../types";

function billingPayload(
  input: OrderCreateInput | OrderUpdateInput,
): Record<string, string> {
  const billing: Record<string, string> = {};
  const set = (key: string, value: string | undefined) => {
    if (value !== undefined) billing[key] = value;
  };

  set("first_name", input.firstName);
  set("last_name", input.lastName);
  set("email", input.email);
  set("phone", input.phone);
  set("address_1", input.address);
  set("city", input.city);
  set("state", input.state);
  set("postcode", input.postcode);
  set("country", input.country);

  return billing;
}

export async function createOrder(input: OrderCreateInput): Promise<WooOrder> {
  const billing = billingPayload(input);
  const paymentMethod = input.paymentMethod ?? "cod";

  return wooWrite<WooOrder>("/orders", "POST", {
    status: input.status ?? "pending",
    payment_method: paymentMethod,
    payment_method_title:
      paymentMethod === "cod" ? "Cash on delivery" : "Online payment",
    set_paid: false,
    billing,
    shipping: billing,
    line_items: [{ product_id: input.productId, quantity: input.quantity }],
    customer_note: input.customerNote ?? "",
  });
}

export async function updateOrder(
  id: number,
  input: OrderUpdateInput,
): Promise<WooOrder> {
  const payload: Record<string, unknown> = {};
  if (input.status) payload.status = input.status;

  const billing = billingPayload(input);
  if (Object.keys(billing).length > 0) payload.billing = billing;
  if (input.customerNote !== undefined) payload.customer_note = input.customerNote;

  return wooWrite<WooOrder>(`/orders/${id}`, "PUT", payload);
}

export async function updateOrderMeta(
  id: number,
  meta: Array<{ key: string; value: string }>,
): Promise<WooOrder> {
  return wooWrite<WooOrder>(`/orders/${id}`, "PUT", { meta_data: meta });
}

export async function deleteOrder(id: number): Promise<WooOrder> {
  return wooWrite<WooOrder>(`/orders/${id}?force=true`, "DELETE");
}

export async function createOrderNote(
  id: number,
  input: OrderNoteInput,
): Promise<WooOrderNote> {
  return wooWrite<WooOrderNote>(`/orders/${id}/notes`, "POST", {
    note: input.note,
    customer_note: input.customerNote ?? false,
  });
}

import {
  getProductById,
  getProductVariationById,
} from "../../utils/woocommerce";
import type {
  ProductBulkStatusResult,
  ProductBulkStockInput,
  ProductCategoryCreateInput,
  ProductCategoryUpdateInput,
  ProductCreateInput,
  ProductCreateResult,
  ProductStockAdjustmentInput,
  ProductUpdateInput,
  ProductVariationInput,
  WooProduct,
  WooProductCategory,
  WooProductStatus,
  WooProductVariation,
} from "../../types";

function productPayload(input: ProductCreateInput | ProductUpdateInput) {
  const payload: Record<string, unknown> = {};
  const source = input as ProductCreateInput;

  if (input.name !== undefined) payload.name = input.name.trim();
  if (input.sku !== undefined) payload.sku = input.sku.trim();
  if (input.status !== undefined) payload.status = input.status;
  if (input.regularPrice !== undefined) payload.regular_price = input.regularPrice;
  if (input.salePrice !== undefined) payload.sale_price = input.salePrice;
  if (input.manageStock !== undefined) payload.manage_stock = input.manageStock;
  if (input.stockQuantity !== undefined) {
    payload.stock_quantity = input.stockQuantity;
  }
  if (input.lowStockAmount !== undefined) {
    payload.low_stock_amount = input.lowStockAmount;
  }
  if (input.description !== undefined) payload.description = input.description;
  if (input.imageUrl !== undefined) {
    payload.images = input.imageUrl.trim()
      ? [{ src: input.imageUrl.trim() }]
      : [];
  }
  if (input.categoryIds !== undefined) {
    payload.categories = input.categoryIds.map((id) => ({ id }));
  }
  if ("type" in input) payload.type = source.type;
  if ("attributes" in input && input.attributes) {
    payload.attributes = input.attributes;
  }

  return payload;
}

export async function createProduct(
  input: ProductCreateInput,
): Promise<ProductCreateResult> {
  const payload = {
    ...productPayload(input),
    type: input.type,
    status: input.status,
    manage_stock: input.manageStock,
    ...(input.manageStock ? { stock_quantity: input.stockQuantity ?? 0 } : {}),
    ...(input.type === "variable"
      ? { attributes: input.attributes ?? [] }
      : {}),
  };
  const product = await wooWrite<WooProduct>("/products", "POST", payload);
  const warnings: string[] = [];
  let variationsCreated = 0;

  if (input.type === "variable" && (input.variants?.length ?? 0) > 0) {
    for (const variant of input.variants ?? []) {
      try {
        await wooWrite<WooProductVariation>(
          `/products/${product.id}/variations`,
          "POST",
          {
            attributes: variant.attributes,
            regular_price: variant.regularPrice ?? input.regularPrice,
            sale_price: variant.salePrice ?? input.salePrice ?? "",
            manage_stock: input.manageStock,
            ...(input.manageStock
              ? { stock_quantity: variant.stockQuantity }
              : {}),
          },
        );
        variationsCreated += 1;
      } catch (error) {
        warnings.push(
          error instanceof Error
            ? error.message
            : "A product variation could not be created.",
        );
      }
    }
  }

  return { product, variationsCreated, warnings };
}

export async function updateProduct(
  id: number,
  input: ProductUpdateInput,
): Promise<WooProduct> {
  return wooWrite<WooProduct>(
    `/products/${id}`,
    "PUT",
    productPayload(input),
  );
}

export async function updateProductStock(
  id: number,
  input: ProductStockAdjustmentInput,
): Promise<WooProduct> {
  const product = await getProductById(id);
  const current = Number(product.stock_quantity ?? 0);
  const quantity =
    input.direction === "in"
      ? current + input.quantity
      : current - input.quantity;

  if (quantity < 0) {
    throw new Error("Stock out quantity cannot exceed available stock.");
  }

  return updateProduct(id, { manageStock: true, stockQuantity: quantity });
}

function variationPayload(input: ProductVariationInput) {
  const payload: Record<string, unknown> = {};

  if (input.attributes !== undefined) payload.attributes = input.attributes;
  if (input.sku !== undefined) payload.sku = input.sku.trim();
  if (input.status !== undefined) payload.status = input.status;
  if (input.regularPrice !== undefined) payload.regular_price = input.regularPrice;
  if (input.salePrice !== undefined) payload.sale_price = input.salePrice;
  if (input.manageStock !== undefined) payload.manage_stock = input.manageStock;
  if (input.stockQuantity !== undefined) payload.stock_quantity = input.stockQuantity;
  if (input.lowStockAmount !== undefined) payload.low_stock_amount = input.lowStockAmount;

  return payload;
}

export async function createProductVariation(
  productId: number,
  input: ProductVariationInput,
): Promise<WooProductVariation> {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations`,
    "POST",
    variationPayload(input),
  );
}

export async function updateProductVariation(
  productId: number,
  variationId: number,
  input: ProductVariationInput,
): Promise<WooProductVariation> {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}`,
    "PUT",
    variationPayload(input),
  );
}

export async function deleteProductVariation(
  productId: number,
  variationId: number,
): Promise<WooProductVariation> {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}?force=true`,
    "DELETE",
  );
}

export async function bulkUpdateProductStock(
  input: ProductBulkStockInput,
): Promise<Array<{ id: number; error?: string }>> {
  return Promise.all(
    input.ids.map(async (id) => {
      try {
        const product = await getProductById(id);
        if (product.type === "variable") {
          throw new Error("Variable products manage stock per variation.");
        }
        const current = Number(product.stock_quantity ?? 0);
        const next =
          input.action === "set"
            ? input.quantity
            : input.action === "add"
              ? current + input.quantity
              : current - input.quantity;
        if (next < 0) throw new Error("Stock cannot become negative.");
        await updateProduct(id, { manageStock: true, stockQuantity: next });
        return { id };
      } catch (error) {
        return {
          id,
          error:
            error instanceof Error ? error.message : "Stock update failed.",
        };
      }
    }),
  );
}

export async function bulkUpdateProductStatus(
  ids: number[],
  status: WooProductStatus,
): Promise<ProductBulkStatusResult> {
  const result: ProductBulkStatusResult = { updated: [], failed: [] };

  await Promise.all(
    ids.map(async (id) => {
      try {
        await updateProduct(id, { status });
        result.updated.push(id);
      } catch (error) {
        result.failed.push({
          id,
          error:
            error instanceof Error
              ? error.message
              : "Product could not be updated.",
        });
      }
    }),
  );

  result.updated.sort((a, b) => a - b);
  result.failed.sort((a, b) => a.id - b.id);
  return result;
}

export async function createProductCategory(input: ProductCategoryCreateInput) {
  const payload: Record<string, unknown> = { name: input.name.trim() };
  if (input.parent && input.parent > 0) payload.parent = input.parent;
  if (input.description?.trim()) payload.description = input.description.trim();
  if (input.imageUrl?.trim()) payload.image = { src: input.imageUrl.trim() };

  return wooWrite<WooProductCategory>("/products/categories", "POST", payload);
}

export async function updateProductCategory(
  id: number,
  input: ProductCategoryUpdateInput,
) {
  const payload: Record<string, unknown> = {};
  if (input.name !== undefined) payload.name = input.name.trim();
  if (input.parent !== undefined) payload.parent = input.parent;
  if (input.description !== undefined) {
    payload.description = input.description.trim();
  }
  if (input.imageUrl !== undefined) {
    payload.image = input.imageUrl.trim()
      ? { src: input.imageUrl.trim() }
      : null;
  }

  return wooWrite<WooProductCategory>(
    `/products/categories/${id}`,
    "PUT",
    payload,
  );
}

export async function deleteProductCategory(id: number) {
  return wooWrite<WooProductCategory>(
    `/products/categories/${id}?force=true`,
    "DELETE",
  );
}

export async function deleteProduct(id: number): Promise<WooProduct> {
  return wooWrite<WooProduct>(`/products/${id}?force=true`, "DELETE");
}

export async function updateProductVariationStock(
  productId: number,
  variationId: number,
  input: ProductStockAdjustmentInput,
): Promise<WooProductVariation> {
  const variation = await getProductVariationById(productId, variationId);
  const current = Number(variation.stock_quantity ?? 0);
  const next =
    input.direction === "in"
      ? current + input.quantity
      : current - input.quantity;

  if (next < 0) {
    throw new Error("Stock out quantity cannot exceed available stock.");
  }

  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}`,
    "PUT",
    { manage_stock: true, stock_quantity: next },
  );
}

interface RestockItem {
  productId: number;
  variationId?: number;
  quantity: number;
}

export async function restoreProductStocks(items: RestockItem[]) {
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const item of items) {
    const productId = Number(item.productId);
    const quantity = Number(item.quantity);

    if (
      !Number.isInteger(productId) ||
      productId <= 0 ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    ) {
      failed += 1;
      errors.push(`Invalid item #${item.productId}`);
      continue;
    }

    try {
      if (item.variationId && Number(item.variationId) > 0) {
        await updateProductVariationStock(productId, Number(item.variationId), {
          direction: "in",
          quantity,
        });
      } else {
        await updateProductStock(productId, { direction: "in", quantity });
      }
      succeeded += 1;
    } catch (error) {
      failed += 1;
      errors.push(
        error instanceof Error ? error.message : `Product #${productId} failed`,
      );
    }
  }

  return { succeeded, failed, errors };
}