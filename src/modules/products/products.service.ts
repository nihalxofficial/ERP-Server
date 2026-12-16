import { getCurrencyDisplay } from "../../config/env";
import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import {
  recordStockMovement,
  syncLowStock,
} from "../inventory/inventory.service";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { getCurrentStoreId } from "../stores/stores.service";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import {
  getOrderById,
  getOrdersPage,
  getProductById,
  getProductCategories,
  getProductsPage,
  getProductVariationById,
  getProductVariations,
  wooWrite,
} from "../../utils/woocommerce";
import type {
  ProductBulkStatusResult,
  ProductBulkStockInput,
  ProductCategoryCreateInput,
  ProductCategoryUpdateInput,
  ProductCreateInput,
  ProductCreateResult,
  ProductDetail,
  ProductListFilters,
  ProductListItem,
  ProductsPageData,
  ProductSortKey,
  ProductStats,
  ProductStockAdjustmentInput,
  ProductUpdateInput,
  ProductVariationInput,
  WooProduct,
  WooProductCategory,
  WooProductStatus,
  WooProductType,
  WooProductVariation,
} from "../../types";

const PER_PAGE = 20;
const LOW_STOCK_SCAN_PAGES = 10;
const LOW_STOCK_SCAN_MAX = LOW_STOCK_SCAN_PAGES * 100;

const SORT_MAP: Record<
  ProductSortKey,
  { orderby: "date" | "title" | "price"; order: "asc" | "desc" }
> = {
  "date-desc": { orderby: "date", order: "desc" },
  "date-asc": { orderby: "date", order: "asc" },
  "name-asc": { orderby: "title", order: "asc" },
  "name-desc": { orderby: "title", order: "desc" },
  "price-asc": { orderby: "price", order: "asc" },
  "price-desc": { orderby: "price", order: "desc" },
};

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isLowStock(product: WooProduct): boolean {
  if (!product.manage_stock) return false;
  const quantity = toNumber(product.stock_quantity);
  if (quantity <= 0) return false;

  const parsedThreshold = Number(product.low_stock_amount);
  const threshold =
    Number.isFinite(parsedThreshold) && parsedThreshold > 0
      ? parsedThreshold
      : LOW_STOCK_FALLBACK;

  return quantity <= threshold;
}

function productAttributes(product: WooProduct): string[] {
  return (product.attributes ?? [])
    .filter((attribute) => (attribute.options ?? []).length > 0)
    .map((attribute) => `${attribute.name}: ${attribute.options.join(", ")}`);
}

function mapProductListItem(
  product: WooProduct,
  fallbackPrice = 0,
): ProductListItem {
  const type: WooProductType = product.type ?? "simple";
  const rawPrice = toNumber(product.price || product.regular_price);

  return {
    id: product.id,
    name: product.name ?? `Product #${product.id}`,
    sku: product.sku ?? "",
    type,
    status: (product.status ?? "publish") as WooProductStatus,
    price: rawPrice > 0 ? rawPrice : fallbackPrice,
    stockQuantity:
      product.stock_quantity === null || product.stock_quantity === undefined
        ? null
        : toNumber(product.stock_quantity),
    stockStatus: product.stock_status ?? "instock",
    manageStock: Boolean(product.manage_stock),
    lowStockAmount:
      product.low_stock_amount === null ||
      product.low_stock_amount === undefined
        ? null
        : toNumber(product.low_stock_amount),
    attributes: productAttributes(product),
    variationCount: product.variations?.length ?? 0,
    image: product.images?.[0]?.src ?? "",
    dateCreated: product.date_created ?? "",
  };
}

function sortItems(
  items: ProductListItem[],
  sort: ProductSortKey,
): ProductListItem[] {
  const sorted = [...items];

  sorted.sort((a, b) => {
    if (sort === "name-asc") return a.name.localeCompare(b.name);
    if (sort === "name-desc") return b.name.localeCompare(a.name);
    if (sort === "price-asc") return a.price - b.price;
    if (sort === "price-desc") return b.price - a.price;

    const aTime = new Date(a.dateCreated).getTime();
    const bTime = new Date(b.dateCreated).getTime();
    return sort === "date-asc" ? aTime - bTime : bTime - aTime;
  });

  return sorted;
}

async function countProducts(
  stockStatus?: "instock" | "outofstock",
  productType?: "simple" | "variable",
): Promise<number> {
  const result = await getProductsPage({
    page: 1,
    perPage: 1,
    stockStatus,
    productType,
    orderby: "date",
    order: "desc",
  });

  return result.total;
}

async function getLowStockProducts(
  search: string,
  productType?: "simple" | "variable",
): Promise<{ products: WooProduct[]; truncated: boolean }> {
  const perPage = 100;
  const products: WooProduct[] = [];
  let truncated = false;

  for (let page = 1; page <= LOW_STOCK_SCAN_PAGES; page += 1) {
    const result = await getProductsPage({
      page,
      perPage,
      search: search || undefined,
      stockStatus: "instock",
      productType,
      orderby: "date",
      order: "desc",
    });

    products.push(...result.products);
    if (result.products.length < perPage) break;

    if (page === LOW_STOCK_SCAN_PAGES && result.total > LOW_STOCK_SCAN_MAX) {
      truncated = true;
    }
  }

  return { products: products.filter(isLowStock), truncated };
}

async function resolveVariableFallbackPrices(
  products: WooProduct[],
): Promise<Map<number, number>> {
  const targets = products.filter(
    (product) =>
      product.type === "variable" &&
      toNumber(product.price || product.regular_price) === 0,
  );

  const map = new Map<number, number>();
  if (targets.length === 0) return map;

  await Promise.all(
    targets.map(async (product) => {
      try {
        const variations = await getProductVariations(product.id);
        const prices = variations
          .map((v) => toNumber(v.price || v.regular_price))
          .filter((price) => price > 0);
        if (prices.length > 0) {
          map.set(product.id, Math.min(...prices));
        }
      } catch {
        // Keep 0 if variations cannot be loaded.
      }
    }),
  );

  return map;
}

export async function getProductsPageData(
  filters: ProductListFilters,
): Promise<ProductsPageData> {
  const warnings: string[] = [];
  const sort = SORT_MAP[filters.sort];
  const { currencySymbol } = getCurrencyDisplay();

  const [totalResult, inStockResult, outOfStockResult, variableResult] =
    await Promise.allSettled([
      countProducts(),
      countProducts("instock"),
      countProducts("outofstock"),
      countProducts(undefined, "variable"),
    ]);

  if (
    [totalResult, inStockResult, outOfStockResult, variableResult].some(
      (result) => result.status === "rejected",
    )
  ) {
    warnings.push("Some product counts could not be loaded.");
  }

  const stats: ProductStats = {
    total: totalResult.status === "fulfilled" ? totalResult.value : 0,
    inStock: inStockResult.status === "fulfilled" ? inStockResult.value : 0,
    outOfStock:
      outOfStockResult.status === "fulfilled" ? outOfStockResult.value : 0,
    variable: variableResult.status === "fulfilled" ? variableResult.value : 0,
  };

  if (filters.stock === "low") {
    const result = await getLowStockProducts(
      filters.q,
      filters.type === "all" ? undefined : filters.type,
    );

    if (result.truncated) {
      warnings.push(
        `Low stock results cover the first ${LOW_STOCK_SCAN_MAX} in-stock products only.`,
      );
    }

    const fallbackPrices = await resolveVariableFallbackPrices(result.products);
    const items = sortItems(
      result.products.map((product) =>
        mapProductListItem(product, fallbackPrices.get(product.id) ?? 0),
      ),
      filters.sort,
    );
    const totalResults = items.length;
    const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
    const page = Math.min(filters.page, totalPages);
    const start = (page - 1) * PER_PAGE;

    return {
      products: items.slice(start, start + PER_PAGE),
      filters: { ...filters, page },
      page,
      perPage: PER_PAGE,
      totalPages,
      totalResults,
      stats,
      currencySymbol,
      warnings,
    };
  }

  const result = await getProductsPage({
    page: filters.page,
    perPage: PER_PAGE,
    search: filters.q || undefined,
    stockStatus:
      filters.stock === "instock"
        ? "instock"
        : filters.stock === "outofstock"
          ? "outofstock"
          : undefined,
    productType: filters.type === "all" ? undefined : filters.type,
    orderby: sort.orderby,
    order: sort.order,
  });

  const fallbackPrices = await resolveVariableFallbackPrices(result.products);

  return {
    products: result.products.map((product) =>
      mapProductListItem(product, fallbackPrices.get(product.id) ?? 0),
    ),
    filters,
    page: filters.page,
    perPage: PER_PAGE,
    totalPages: result.totalPages,
    totalResults: result.total,
    stats,
    currencySymbol,
    warnings,
  };
}

export async function getProductDetail(id: number): Promise<ProductDetail> {
  const [product, variations] = await Promise.all([
    getProductById(id),
    getProductVariations(id).catch(() => []),
  ]);

  const images = (product.images ?? [])
    .map((image) => image.src)
    .filter((src): src is string => Boolean(src));

  return {
    ...mapProductListItem(product),
    description: product.description ?? "",
    shortDescription: product.short_description ?? "",
    images: Array.from(new Set(images)),
    regularPrice: toNumber(product.regular_price),
    salePrice: toNumber(product.sale_price),
    categories: (product.categories ?? [])
      .map((category) => category.name)
      .filter((name): name is string => Boolean(name)),
    categoryIds: (product.categories ?? []).map((category) => category.id),
    attributeOptions: (product.attributes ?? [])
      .filter((attribute) => (attribute.options ?? []).length > 0)
      .map((attribute) => ({
        name: attribute.name,
        options: attribute.options,
      })),
    variations,
  };
}

function productPayload(input: ProductCreateInput | ProductUpdateInput) {
  const payload: Record<string, unknown> = {};
  const source = input as ProductCreateInput;
  const isVariable = source.type === "variable";

  if (input.name !== undefined) payload.name = input.name.trim();
  if (input.sku !== undefined) payload.sku = input.sku.trim();
  if (input.status !== undefined) payload.status = input.status;
  if (!isVariable) {
    if (input.regularPrice !== undefined) payload.regular_price = input.regularPrice;
    if (input.salePrice !== undefined) payload.sale_price = input.salePrice;
    if (input.manageStock !== undefined) payload.manage_stock = input.manageStock;
    if (input.stockQuantity !== undefined) {
      payload.stock_quantity = input.stockQuantity;
    }
    if (input.lowStockAmount !== undefined) {
      payload.low_stock_amount = input.lowStockAmount;
    }
  } else {
    payload.manage_stock = false;
  }
  if (input.description !== undefined) payload.description = input.description;
  if (input.imageId) {
    payload.images = [{ id: input.imageId }];
  } else if (input.imageUrl !== undefined) {
    payload.images = input.imageUrl.trim()
      ? [{ src: input.imageUrl.trim() }]
      : [];
  }
  if (input.categoryIds !== undefined) {
    payload.categories = input.categoryIds.map((id) => ({ id }));
  }
  if ("type" in input && source.type !== undefined) payload.type = source.type;
  if ("attributes" in input && input.attributes !== undefined) {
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
    ...(input.type === "variable"
      ? { manage_stock: false, attributes: input.attributes ?? [] }
      : {
          manage_stock: input.manageStock,
          ...(input.manageStock ? { stock_quantity: input.stockQuantity ?? 0 } : {}),
        }),
  };
  const product = await wooWrite<WooProduct>("/products", "POST", payload);
  const warnings: string[] = [];
  let variationsCreated = 0;

  if (input.type === "variable" && (input.variants?.length ?? 0) > 0) {
    const items = (input.variants ?? []).map((variant) => {
      const manageVarStock = variant.manageStock ?? input.manageStock;
      const item: Record<string, unknown> = {
        attributes: variant.attributes,
        regular_price: variant.regularPrice ?? input.regularPrice ?? "",
        sale_price: variant.salePrice ?? input.salePrice ?? "",
        manage_stock: manageVarStock,
      };
      if (variant.sku?.trim()) {
        item.sku = variant.sku.trim();
      }
      if (manageVarStock) {
        item.stock_quantity = variant.stockQuantity ?? 0;
        const threshold = variant.lowStockAmount ?? input.lowStockAmount;
        if (threshold !== undefined) {
          item.low_stock_amount = threshold;
        }
      }
      if (variant.imageId) {
        item.image = { id: variant.imageId };
      } else if (variant.imageUrl?.trim()) {
        item.image = { src: variant.imageUrl.trim() };
      }
      return item;
    });

    for (let i = 0; i < items.length; i += 50) {
      const chunk = items.slice(i, i + 50);
      try {
        const result = await wooWrite<{
          create?: Array<WooProductVariation & { error?: { message?: string } }>;
        }>(`/products/${product.id}/variations/batch`, "POST", {
          create: chunk,
        });
        for (const created of result.create ?? []) {
          if (created.error?.message) {
            warnings.push(created.error.message);
          } else if (created.id) {
            variationsCreated += 1;
          }
        }
      } catch (error) {
        warnings.push(
          error instanceof Error
            ? error.message
            : "Product variations could not be created.",
        );
      }
    }
  }

  return { product, variationsCreated, warnings };
}

export async function updateProduct(
  id: number,
  input: ProductUpdateInput,
  skipStockLog = false,
  actor?: { id?: string; name?: string },
) {
  const trackStock =
    !skipStockLog &&
    input.stockQuantity !== undefined &&
    input.manageStock !== false;
  const beforeProduct = skipStockLog ? null : await getProductById(id);
  const updated = await wooWrite<WooProduct>(
    `/products/${id}`,
    "PUT",
    productPayload(input),
  );

  if (beforeProduct) {
    const priceBefore = Number(beforeProduct.regular_price ?? 0);
    const priceAfter = Number(updated.regular_price ?? input.regularPrice ?? 0);
    if (priceBefore !== priceAfter) {
      await recordStockMovement({
        productId: id,
        productName: updated.name ?? beforeProduct.name ?? "",
        direction: "price",
        quantity: 0,
        beforeQty: null,
        afterQty: null,
        beforePrice: priceBefore,
        afterPrice: priceAfter,
        actorId: actor?.id,
        actorName: actor?.name,
        note: `Price ${priceBefore} → ${priceAfter}`,
      });
    }
  }

  if (trackStock && beforeProduct) {
    const before = Number(beforeProduct.stock_quantity ?? 0);
    const after = Number(updated.stock_quantity ?? input.stockQuantity ?? 0);

    if (before !== after) {
      await recordStockMovement({
        productId: id,
        productName: updated.name ?? beforeProduct.name ?? "",
        direction: after > before ? "in" : "out",
        quantity: Math.abs(after - before),
        beforeQty: before,
        afterQty: after,
        actorId: actor?.id,
        actorName: actor?.name,
        note: "Product edit",
      });
      await syncLowStock({
        productId: id,
        productName: updated.name ?? beforeProduct.name ?? "",
        sku: updated.sku ?? beforeProduct.sku ?? null,
        stock: after,
        threshold: Number(
          updated.low_stock_amount ??
            beforeProduct.low_stock_amount ??
            LOW_STOCK_FALLBACK,
        ),
      });
    }
  }

  return updated;
}

async function withProductStockLock<T>(
  productId: number,
  fn: () => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${productId})`;
      return fn();
    },
    { timeout: 30_000 },
  );
}

export async function updateProductStock(
  id: number,
  input: ProductStockAdjustmentInput,
  actor?: { id?: string; name?: string },
) {
  return withProductStockLock(id, async () => {
    const product = await getProductById(id);
    const current = Number(product.stock_quantity ?? 0);
    const quantity =
      input.direction === "in"
        ? current + input.quantity
        : current - input.quantity;

    if (quantity < 0) {
      throw createAppError(
        "Stock out quantity cannot exceed available stock.",
        422,
      );
    }

    const updated = await updateProduct(
      id,
      { manageStock: true, stockQuantity: quantity },
      true,
    );

    await recordStockMovement({
      productId: id,
      productName: product.name ?? "",
      direction: input.direction,
      quantity: input.quantity,
      beforeQty: current,
      afterQty: quantity,
      actorId: actor?.id,
      actorName: actor?.name,
      note: input.note,
    });
    await syncLowStock({
      productId: id,
      productName: product.name ?? "",
      sku: product.sku ?? null,
      stock: quantity,
      threshold: Number(product.low_stock_amount ?? LOW_STOCK_FALLBACK),
    });

    const verified = await getProductById(id);
    const actual = Number(verified.stock_quantity ?? 0);
    if (actual !== quantity) {
      await prisma.activityLog.create({
        data: {
          actor: "System",
          action: "stock_conflict",
          entity: "product",
          entityId: String(id),
          meta: { expected: quantity, actual },
        },
      });
    }

    return updated;
  });
}

export async function deleteProduct(id: number) {
  await wooWrite<WooProduct>(`/products/${id}?force=true`, "DELETE");
  return { deleted: true, id };
}

function variationPayload(input: ProductVariationInput, isCreate = false) {
  const payload: Record<string, unknown> = {};
  if (input.attributes !== undefined) payload.attributes = input.attributes;
  if (input.sku !== undefined) {
    const trimmedSku = input.sku.trim();
    if (!isCreate || trimmedSku) {
      payload.sku = trimmedSku;
    }
  }
  if (input.status !== undefined) payload.status = input.status;
  if (input.regularPrice !== undefined) payload.regular_price = input.regularPrice;
  if (input.salePrice !== undefined) payload.sale_price = input.salePrice;
  if (input.manageStock !== undefined) payload.manage_stock = input.manageStock;
  if (input.stockQuantity !== undefined && input.manageStock !== false) {
    payload.stock_quantity = input.stockQuantity;
  }
  if (input.lowStockAmount !== undefined && input.manageStock !== false) {
    payload.low_stock_amount = input.lowStockAmount;
  }
  if (input.imageId) {
    payload.image = { id: input.imageId };
  } else if (input.imageUrl !== undefined) {
    const trimmed = input.imageUrl.trim();
    if (trimmed) {
      payload.image = { src: trimmed };
    } else if (!isCreate) {
      payload.image = null;
    }
  }
  return payload;
}

export async function createProductVariation(
  productId: number,
  input: ProductVariationInput,
) {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations`,
    "POST",
    variationPayload(input, true),
  );
}

export async function updateProductVariation(
  productId: number,
  variationId: number,
  input: ProductVariationInput,
) {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}`,
    "PUT",
    variationPayload(input, false),
  );
}

export async function updateProductVariationStock(
  productId: number,
  variationId: number,
  input: ProductStockAdjustmentInput,
  actor?: { id?: string; name?: string },
) {
  return withProductStockLock(productId, async () => {
    const variation = await getProductVariationById(productId, variationId);
  const current = Number(variation.stock_quantity ?? 0);
  const next =
    input.direction === "in"
      ? current + input.quantity
      : current - input.quantity;

  if (next < 0) {
    throw createAppError("Stock out quantity cannot exceed available stock.", 422);
  }

  const updated = await wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}`,
    "PUT",
    { manage_stock: true, stock_quantity: next },
  );
  const product = await getProductById(productId);

  await recordStockMovement({
    productId,
    variationId,
    productName: product.name ?? "",
    direction: input.direction,
    quantity: input.quantity,
    beforeQty: current,
    afterQty: next,
    actorId: actor?.id,
    actorName: actor?.name,
    note: input.note,
  });
  await syncLowStock({
    productId,
    variationId,
    productName: product.name ?? "",
    sku: variation.sku ?? null,
    stock: next,
    threshold: Number(product.low_stock_amount ?? LOW_STOCK_FALLBACK),
  });

  return updated;
  });
}

export async function deleteProductVariation(
  productId: number,
  variationId: number,
) {
  return wooWrite<WooProductVariation>(
    `/products/${productId}/variations/${variationId}?force=true`,
    "DELETE",
  );
}

export async function bulkUpdateProductStock(input: ProductBulkStockInput) {
  return Promise.all(
    Array.from(new Set(input.ids)).map((id) =>
      withProductStockLock(id, async () => {
        try {
          const product = await getProductById(id);
        if (product.type === "variable") {
          throw createAppError("Variable products manage stock per variation.", 422);
        }
        const current = Number(product.stock_quantity ?? 0);
        const next =
          input.action === "set"
            ? input.quantity
            : input.action === "add"
              ? current + input.quantity
              : current - input.quantity;
        if (next < 0) throw createAppError("Stock cannot become negative.", 422);
        await updateProduct(id, { manageStock: true, stockQuantity: next }, true);
        await recordStockMovement({
          productId: id,
          productName: product.name ?? "",
          direction:
            input.action === "remove"
              ? "out"
              : input.action === "add"
                ? "in"
                : "adjust",
          quantity: input.quantity,
          beforeQty: current,
          afterQty: next,
          note: "Bulk stock update",
        });
        await syncLowStock({
          productId: id,
          productName: product.name ?? "",
          sku: product.sku ?? null,
          stock: next,
          threshold: Number(product.low_stock_amount ?? LOW_STOCK_FALLBACK),
        });
        return { id };
      } catch (error) {
        return {
          id,
          error:
            error instanceof Error ? error.message : "Stock update failed.",
        };
      }
      }),
    ),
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

export async function listCategories() {
  return getProductCategories();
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

export async function getReturnRestockCandidates() {
  const { orders: cancelledOrders } = await getOrdersPage({
    page: 1,
    perPage: 50,
    status: "cancelled",
  });

  // A scanned return must appear here whatever the Woo status is, including
  // a resent parcel returned again under a new consignment.
  const pendingLogs = await prisma.receivedLog.findMany({
    where: { stockRestored: false, storeId: await getCurrentStoreId() },
    orderBy: { receivedAt: "desc" },
    take: 100,
    select: { invoice: true, orderId: true },
  });

  const orderById = new Map(cancelledOrders.map((order) => [order.id, order]));
  const pendingOrderIds = [
    ...new Set(
      pendingLogs
        .map((log) => log.orderId)
        .filter((id): id is number => Boolean(id) && !orderById.has(id as number)),
    ),
  ];
  const pendingOrders = await Promise.all(
    pendingOrderIds.map((id) => getOrderById(id).catch(() => null)),
  );
  for (const order of pendingOrders) {
    if (order) orderById.set(order.id, order);
  }

  const orders = [...orderById.values()];
  const storeId = await getCurrentStoreId();
  const orderIds = orders.map((order) => order.id);
  const orderNumbers = orders.map((order) => order.number || String(order.id));
  const logs = await prisma.receivedLog.findMany({
    where: {
      storeId,
      OR: [
        ...(orderIds.length ? [{ orderId: { in: orderIds } }] : []),
        ...(orderNumbers.length ? [{ invoice: { in: orderNumbers } }] : []),
      ],
    },
    select: { orderId: true, invoice: true, stockRestored: true },
  });
  const pendingInvoices = new Set(
    logs.filter((row) => !row.stockRestored).map((row) => row.invoice),
  );
  const restockedInvoices = new Set(
    logs.filter((row) => row.stockRestored).map((row) => row.invoice),
  );
  const restockedOrderIds = new Set(
    logs.filter((row) => row.stockRestored && row.orderId).map((row) => row.orderId),
  );

  const pendingOrderIdSet = new Set(
    pendingLogs.map((log) => log.orderId).filter(Boolean),
  );

  return orders
    .filter((order) => {
      const number = order.number || String(order.id);
      // Hide only when every received parcel for this order is restocked.
      return (
        pendingOrderIdSet.has(order.id) ||
        pendingInvoices.has(number) ||
        (!restockedOrderIds.has(order.id) && !restockedInvoices.has(number))
      );
    })
    .map((order) => {
      const items = (order.line_items ?? [])
        .filter((item) => item.product_id > 0 && (Number(item.quantity) || 0) > 0)
        .map((item) => ({
          productId: item.product_id,
          variationId:
            item.variation_id && item.variation_id > 0
              ? item.variation_id
              : undefined,
          name: item.name ?? `Product #${item.product_id}`,
          quantity: Number(item.quantity) || 0,
        }));

      const customerName =
        [order.billing?.first_name, order.billing?.last_name]
          .filter(Boolean)
          .join(" ")
          .trim() || "Guest";

      return {
        orderId: order.id,
        orderNumber: order.number || String(order.id),
        customerName,
        status: order.status,
        dateCreated: order.date_created,
        items,
        totalUnits: items.reduce((sum, item) => sum + item.quantity, 0),
      };
    })
    .filter((row) => row.items.length > 0);
}

export async function restoreProductStocks(
  items: Array<{
    productId: number;
    variationId?: number;
    quantity: number;
    orderNumber?: string;
    orderId?: number;
  }>,
  options: { skipClaim?: boolean } = {},
) {
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  // Restock must name its order, otherwise there is no claim guarding it
  // and the same stock could be restored again and again.
  if (items.some((item) => !item.orderNumber?.trim())) {
    throw createAppError(
      "Order number is required to restock a return.",
      422,
    );
  }

  const orderNumbers = [
    ...new Set(items.map((item) => item.orderNumber).filter(Boolean)),
  ] as string[];

  // Verify quantities against the real Woo order when its ID is known, so a
  // client cannot restock more units than the order contained.
  for (const item of items) {
    if (!item.orderId) continue;
    const order = await getOrderById(item.orderId).catch(() => null);
    if (!order) continue;
    const ordered = (order.line_items ?? [])
      .filter(
        (line) =>
          line.product_id === item.productId &&
          (item.variationId
            ? line.variation_id === item.variationId
            : !line.variation_id),
      )
      .reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
    if (ordered > 0 && item.quantity > ordered) {
      throw createAppError(
        `Restock quantity ${item.quantity} exceeds ordered quantity ${ordered} for product #${item.productId}.`,
        422,
      );
    }
  }
  const orderIdByNumber = new Map(
    items
      .filter((item) => item.orderNumber && item.orderId)
      .map((item) => [item.orderNumber as string, item.orderId as number]),
  );
  const claims: Array<{ id: number; created: boolean }> = [];

  const releaseClaims = async () => {
    for (const claim of claims) {
      if (claim.created) {
        await prisma.receivedLog
          .delete({ where: { id: claim.id } })
          .catch(() => undefined);
      } else {
        await prisma.receivedLog
          .update({ where: { id: claim.id }, data: { stockRestored: false } })
          .catch(() => undefined);
      }
    }
  };

  const claimStoreId = await getCurrentStoreId();

  if (!options.skipClaim) {
  for (const invoice of orderNumbers) {
    // Claim the oldest not-yet-restocked parcel for this order, so a resent
    // parcel returned again can restock even after an earlier return did.
    const orderId = orderIdByNumber.get(invoice);
    const existing = await prisma.receivedLog.findFirst({
      where: {
        stockRestored: false,
        storeId: claimStoreId,
        OR: [{ invoice }, ...(orderId ? [{ orderId }] : [])],
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });

    if (existing) {
      const claim = await prisma.receivedLog.updateMany({
        where: { id: existing.id, stockRestored: false },
        data: { stockRestored: true },
      });

      if (claim.count === 0) {
        await releaseClaims();
        return { succeeded: 0, failed: 0, errors: [], skipped: true };
      }

      claims.push({ id: existing.id, created: false });
    } else if (
      await prisma.receivedLog.findFirst({
        where: {
          stockRestored: true,
          storeId: claimStoreId,
          OR: [{ invoice }, ...(orderId ? [{ orderId }] : [])],
        },
        select: { id: true },
      })
    ) {
      await releaseClaims();
      return { succeeded: 0, failed: 0, errors: [], skipped: true };
    } else {
      const created = await prisma.receivedLog.create({
        data: {
          storeId: claimStoreId,
          invoice,
          stockRestored: true,
          note: "Manual return restock",
        },
      });
      claims.push({ id: created.id, created: true });
    }
  }
  }

  for (const item of items) {
    const productId = Number(item.productId);
    const quantity = Number(item.quantity);

    try {
      if (item.variationId && Number(item.variationId) > 0) {
        await updateProductVariationStock(
          productId,
          Number(item.variationId),
          { direction: "in", quantity },
        );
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

  if (succeeded === 0 && failed > 0) {
    await releaseClaims();
  } else if (failed > 0) {
    errors.push(
      "Some items failed. Fix them manually and do not restock this return again.",
    );
  }

  if (succeeded > 0) {
    for (const orderNumber of orderNumbers) {
      const orderId =
        orderIdByNumber.get(orderNumber) ??
        (/^\d+$/.test(orderNumber) ? Number(orderNumber) : undefined);
      if (!orderId) continue;
      await recordOrderTimeline({
        orderId,
        type: "restock",
        actor: "System",
        message: `Return restock completed for invoice ${orderNumber} (${succeeded} item(s)).`,
      });
    }
  }

  return { succeeded, failed, errors, skipped: false };
}

export async function getProductCost(productId: number) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  return prisma.productCost.findFirst({
    where: { productId, storeId },
    select: { cost: true, note: true, source: true },
  });
}

export async function saveProductCost(
  productId: number,
  cost: number,
  note?: string,
) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  return prisma.productCost.upsert({
    where: { storeId_productId: { storeId, productId } },
    update: { cost, note: note ?? null, source: "manual" },
    create: {
      storeId,
      productId,
      cost,
      note: note ?? null,
      source: "manual",
    },
  });
}
