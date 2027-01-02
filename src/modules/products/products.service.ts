import { getCurrencyDisplay } from "../../config/env";
import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { recordOrderTimeline } from "../orders/orderTimeline.service";
import { getCurrentStoreId } from "../stores/stores.service";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import { normalizeSize } from "../../utils/size-resolver";
import { recordStockMovement } from "../inventory/inventory.service";
import {
  changeErpProductStock,
  DEFAULT_ERP_STOCK,
  getErpOutOfStockProductIds,
  getErpProductMetaMap,
  type ProductMetaSummary,
} from "./products.stock";
import {
  getOrderById,
  getOrdersPage,
  getProductById,
  getProductCategories,
  getProductsPage,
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

function isLowStock(product: WooProduct, stock: number): boolean {
  if (stock <= 0) return false;

  const parsedThreshold = Number(product.low_stock_amount);
  const threshold =
    Number.isFinite(parsedThreshold) && parsedThreshold > 0
      ? parsedThreshold
      : LOW_STOCK_FALLBACK;

  return stock <= threshold;
}

function productAttributes(product: WooProduct): string[] {
  return (product.attributes ?? [])
    .filter((attribute) => (attribute.options ?? []).length > 0)
    .map((attribute) => `${attribute.name}: ${attribute.options.join(", ")}`);
}

function mapProductListItem(
  product: WooProduct,
  fallbackPrice = 0,
  erpStock = DEFAULT_ERP_STOCK,
  meta?: ProductMetaSummary,
): ProductListItem {
  const type: WooProductType = product.type ?? "simple";
  const rawPrice = toNumber(product.price || product.regular_price);
  const stock = Math.trunc(meta?.stock ?? erpStock);

  return {
    id: product.id,
    name: product.name ?? `Product #${product.id}`,
    sku: product.sku ?? "",
    type,
    status: (product.status ?? "publish") as WooProductStatus,
    price: rawPrice > 0 ? rawPrice : fallbackPrice,
    stockQuantity: stock,
    stockStatus: stock > 0 ? "instock" : "outofstock",
    manageStock: true,
    lowStockAmount: LOW_STOCK_FALLBACK,
    isSized: meta?.isSized ?? false,
    sizeStocks: meta?.sizes ?? [],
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
      productType,
      orderby: "date",
      order: "desc",
    });
    const stockMap = await getErpProductMetaMap(
      result.products.map((product) => product.id),
    );

    products.push(
      ...result.products.filter((product) => {
        const meta = stockMap.get(product.id);
        if (meta && meta.isSized && meta.sizes.length > 0) {
          return meta.sizes.some((row) => isLowStock(product, row.stock));
        }
        return isLowStock(product, meta?.stock ?? DEFAULT_ERP_STOCK);
      }),
    );
    if (result.products.length < perPage) break;

    if (page === LOW_STOCK_SCAN_PAGES && result.total > LOW_STOCK_SCAN_MAX) {
      truncated = true;
    }
  }

  return { products, truncated };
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

  const [totalResult, variableResult, outOfStockIdsResult] =
    await Promise.allSettled([
      countProducts(),
      countProducts(undefined, "variable"),
      getErpOutOfStockProductIds(),
    ]);

  if (
    [totalResult, variableResult, outOfStockIdsResult].some(
      (result) => result.status === "rejected",
    )
  ) {
    warnings.push("Some product counts could not be loaded.");
  }

  const outOfStockIds =
    outOfStockIdsResult.status === "fulfilled" ? outOfStockIdsResult.value : [];
  const totalProducts =
    totalResult.status === "fulfilled" ? totalResult.value : 0;
  const outOfStock = Math.min(totalProducts, outOfStockIds.length);
  const stats: ProductStats = {
    total: totalProducts,
    inStock: Math.max(0, totalProducts - outOfStock),
    outOfStock,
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
    const stockMap = await getErpProductMetaMap(
      result.products.map((product) => product.id),
    );
    const items = sortItems(
      result.products.map((product) => {
        const meta = stockMap.get(product.id);
        return mapProductListItem(
          product,
          fallbackPrices.get(product.id) ?? 0,
          meta?.stock ?? DEFAULT_ERP_STOCK,
          meta,
        );
      }),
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
    include:
      filters.stock === "outofstock" ? outOfStockIds : undefined,
    exclude:
      filters.stock === "instock" && outOfStockIds.length > 0
        ? outOfStockIds
        : undefined,
    productType: filters.type === "all" ? undefined : filters.type,
    orderby: sort.orderby,
    order: sort.order,
  });

  const fallbackPrices = await resolveVariableFallbackPrices(result.products);
  const stockMap = await getErpProductMetaMap(
    result.products.map((product) => product.id),
  );

  return {
    products: result.products.map((product) => {
      const meta = stockMap.get(product.id);
      return mapProductListItem(
        product,
        fallbackPrices.get(product.id) ?? 0,
        meta?.stock ?? DEFAULT_ERP_STOCK,
        meta,
      );
    }),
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

  const stockMap = await getErpProductMetaMap([product.id]);
  const meta = stockMap.get(product.id);

  return {
    ...mapProductListItem(
      product,
      0,
      meta?.stock ?? DEFAULT_ERP_STOCK,
      meta,
    ),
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
    ...(input.type === "variable" ? { attributes: input.attributes ?? [] } : {}),
  };
  const product = await wooWrite<WooProduct>("/products", "POST", payload);
  const warnings: string[] = [];
  let variationsCreated = 0;

  if (input.type === "variable" && (input.variants?.length ?? 0) > 0) {
    const items = (input.variants ?? []).map((variant) => {
      const item: Record<string, unknown> = {
        attributes: variant.attributes,
        regular_price: variant.regularPrice ?? input.regularPrice ?? "",
        sale_price: variant.salePrice ?? input.salePrice ?? "",
      };
      if (variant.sku?.trim()) {
        item.sku = variant.sku.trim();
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
  actor?: { id?: string; name?: string },
) {
  const beforeProduct = await getProductById(id);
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

  return updated;
}

export async function updateProductStock(
  id: number,
  input: ProductStockAdjustmentInput,
  actor?: { id?: string; name?: string },
) {
  const product = await getProductById(id).catch(() => null);
  const result = await changeErpProductStock({
    productId: id,
    size: input.size ?? "",
    productName: product?.name ?? "",
    sku: product?.sku ?? null,
    mode:
      input.direction === "set"
        ? "set"
        : input.direction === "in"
          ? "in"
          : "out",
    quantity: input.quantity,
    type: "adjust",
    actorId: actor?.id,
    actorName: actor?.name,
    note: input.note?.trim() || null,
  });

  return {
    productId: id,
    size: result.size,
    stock: result.after,
    before: result.before,
    after: result.after,
  };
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
  const product = await getProductById(productId).catch(() => null);
  const result = await changeErpProductStock({
    productId,
    productName: product?.name ?? "",
    sku: product?.sku ?? null,
    mode: input.direction === "in" ? "in" : "out",
    quantity: input.quantity,
    type: "variation_adjust",
    actorId: actor?.id,
    actorName: actor?.name,
    note: input.note
      ? `Variation ${variationId}: ${input.note}`
      : `Variation ${variationId}`,
  });

  return { productId, variationId, stock: result.after };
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

export async function bulkUpdateProductStock(
  input: ProductBulkStockInput,
  actor?: { id?: string; name?: string },
) {
  return Promise.all(
    Array.from(new Set(input.ids)).map(async (id) => {
      try {
        const product = await getProductById(id).catch(() => null);
        const result = await changeErpProductStock({
          productId: id,
          size: input.size ?? "",
          productName: product?.name ?? "",
          sku: product?.sku ?? null,
          mode:
            input.action === "set"
              ? "set"
              : input.action === "add"
                ? "in"
                : "out",
          quantity: input.quantity,
          type: "bulk_stock",
          actorId: actor?.id,
          actorName: actor?.name,
          note: input.note?.trim() || "Bulk stock update",
        });
        return { id, size: result.size, stock: result.after };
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
    size?: string;
  }>,
  _options?: { skipClaim?: boolean },
) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  const byOrder = new Map<number, typeof items>();
  for (const item of items) {
    const orderId = Number(item.orderId) || 0;
    if (!orderId) {
      failed += 1;
      errors.push(
        `Product #${item.productId} is missing an orderId. Use /courier/scan or manual Stock In.`,
      );
      continue;
    }
    const list = byOrder.get(orderId) ?? [];
    list.push(item);
    byOrder.set(orderId, list);
  }

  for (const [orderId, orderItems] of byOrder.entries()) {
    try {
      await prisma.$transaction(async (tx) => {
        const lines = await tx.$queryRaw<
          Array<{
            id: number;
            lineItemId: number;
            productId: number;
            size: string;
            outQty: number;
            returnedQty: number;
          }>
        >`SELECT id, "lineItemId", "productId", size, "outQty", "returnedQty" FROM "OrderStockLine" WHERE "storeId" = ${storeId} AND "orderId" = ${orderId} AND "outQty" > 0 FOR UPDATE`;

        for (const reqItem of orderItems) {
          const requestedSize = normalizeSize(reqItem.size);
          const targetLine = lines.find(
            (l) =>
              l.productId === Number(reqItem.productId) &&
              (!requestedSize ||
                normalizeSize(l.size) === requestedSize) &&
              l.outQty > 0,
          );
          if (!targetLine) {
            failed += 1;
            errors.push(
              `Order #${orderId} product #${reqItem.productId} has no remaining outQty to restock.`,
            );
            continue;
          }
          const qty = Math.min(targetLine.outQty, Math.max(0, Number(reqItem.quantity) || 0));
          if (qty <= 0) continue;

          const targetSize = normalizeSize(targetLine.size);
          const metaRows = await tx.$queryRaw<
            Array<{ id: number; size: string; stock: number; cost: number }>
          >`SELECT id, size, stock, cost FROM "ErpProductMeta" WHERE "storeId" = ${storeId} AND "productId" = ${targetLine.productId} FOR UPDATE`;
          const meta = metaRows.find(
            (r) => normalizeSize(r.size) === targetSize,
          );
          const before = meta?.stock ?? DEFAULT_ERP_STOCK;
          const after = before + qty;

          if (meta) {
            await tx.erpProductMeta.update({
              where: { id: meta.id },
              data: { stock: after },
            });
          } else {
            await tx.erpProductMeta.create({
              data: {
                storeId,
                productId: targetLine.productId,
                size: targetSize,
                stock: after,
                cost: metaRows.find((r) => r.cost > 0)?.cost ?? metaRows[0]?.cost ?? 0,
                source: "auto",
              },
            });
          }

          await tx.orderStockLine.update({
            where: { id: targetLine.id },
            data: {
              outQty: targetLine.outQty - qty,
              returnedQty: targetLine.returnedQty + qty,
            },
          });
          targetLine.outQty -= qty;

          await tx.stockLog.create({
            data: {
              storeId,
              productId: targetLine.productId,
              size: targetSize,
              type: "return_restock",
              quantity: qty,
              beforeQty: before,
              afterQty: after,
              orderId,
              actorName: "System",
              note: reqItem.orderNumber
                ? `Return restock for invoice ${reqItem.orderNumber}`
                : "Return restock",
            },
          });
          succeeded += 1;
        }
      });
    } catch (error) {
      failed += 1;
      errors.push(
        error instanceof Error ? error.message : `Order #${orderId} failed.`,
      );
    }
  }

  return { succeeded, failed, errors, skipped: false };
}

export async function getProductCost(productId: number) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId, productId },
    select: { size: true, cost: true, stock: true, note: true, source: true },
    orderBy: { size: "asc" },
  });
  if (rows.length === 0) return null;
  const sizedRows = rows.filter((row) => row.size !== "");
  const activeRows = sizedRows.length > 0 ? sizedRows : rows;
  const totalStock = activeRows.reduce((sum, row) => sum + row.stock, 0);
  return {
    cost: activeRows[0]?.cost ?? rows[0].cost,
    stock: totalStock,
    note: activeRows[0]?.note ?? rows[0].note,
    source: activeRows[0]?.source ?? rows[0].source,
    sizes: rows,
  };
}

export async function saveProductCost(
  productId: number,
  cost: number,
  note?: string,
) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const existing = await prisma.erpProductMeta.findMany({
    where: { storeId, productId },
    select: { id: true },
  });
  if (existing.length > 0) {
    // Cost updates apply to all size rows of a product.
    await prisma.erpProductMeta.updateMany({
      where: { storeId, productId },
      data: { cost, note: note ?? null, source: "manual" },
    });
    return prisma.erpProductMeta.findFirst({
      where: { storeId, productId },
      orderBy: { size: "asc" },
    });
  }
  return prisma.erpProductMeta.create({
    data: {
      storeId,
      productId,
      size: "",
      cost,
      stock: DEFAULT_ERP_STOCK,
      note: note ?? null,
      source: "manual",
    },
  });
}
