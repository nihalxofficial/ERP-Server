import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import { runWithStore } from "../../utils/requestContext";
import { getContextStoreId } from "../../utils/requestContext";
import {
  normalizeSize,
  resolveAllOrderLineSizes,
  SIZE_NEEDS_REVIEW,
  type VariationAttribute,
} from "../../utils/size-resolver";
import { getOrderById, getProductVariations } from "../../utils/woocommerce";
import type { WooOrder } from "../../types";
import { recordStockMovement, syncLowStock } from "../inventory/inventory.service";
import { canAccessStore, getCurrentStoreId } from "../stores/stores.service";
import { DEFAULT_ERP_STOCK } from "./products.stock";
import {
  isDispatchedCourierStatus,
  planOrderStockSync,
  resolveSizeReviewStoreId,
} from "./order-stock";

async function resolveReviewStoreId(actor?: {
  id?: string;
  role?: string;
}): Promise<number | null> {
  const selectedStoreId = getContextStoreId() ?? null;
  if (!selectedStoreId) return null;
  const role = actor?.role ?? "staff";
  if (role === "admin") {
    return resolveSizeReviewStoreId({
      selectedStoreId,
      role,
      accessibleStoreIds: [],
    });
  }
  if (!actor?.id) {
    return resolveSizeReviewStoreId({
      selectedStoreId,
      role,
      accessibleStoreIds: [],
    });
  }
  const allowed = await canAccessStore(actor.id, role, selectedStoreId).catch(
    () => false,
  );
  return resolveSizeReviewStoreId({
    selectedStoreId,
    role,
    accessibleStoreIds: allowed ? [selectedStoreId] : [],
  });
}

export interface SizeReviewRow {
  id: number;
  storeId: number;
  orderId: number;
  orderNumber: string;
  orderStatus: string;
  lineItemId: number;
  productId: number;
  productName: string;
  quantity: number;
  availableSizes: string[];
}

export async function listSizeReviewLines(actor?: {
  id?: string;
  role?: string;
}): Promise<SizeReviewRow[]> {
  const storeId = await resolveReviewStoreId(actor);
  if (!storeId) return [];
  const lines = await prisma.orderStockLine.findMany({
    where: {
      needsReview: true,
      storeId,
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  if (lines.length === 0) return [];

  const productIds = Array.from(new Set(lines.map((line) => line.productId)));
  const metaRows = await prisma.erpProductMeta.findMany({
    where: {
      storeId,
      productId: { in: productIds },
    },
    select: { storeId: true, productId: true, size: true },
  });
  const sizesByProduct = new Map<string, Set<string>>();
  for (const row of metaRows) {
    const size = normalizeSize(row.size);
    if (!size) continue;
    const key = `${row.storeId ?? 0}:${row.productId}`;
    const set = sizesByProduct.get(key) ?? new Set<string>();
    set.add(size);
    sizesByProduct.set(key, set);
  }

  const orderCache = new Map<string, Promise<WooOrder | null>>();
  const loadOrder = (lineStoreId: number, orderId: number) => {
    const key = `${lineStoreId}:${orderId}`;
    const cached = orderCache.get(key);
    if (cached) return cached;
    const pending = runWithStore(
      lineStoreId > 0 ? lineStoreId : undefined,
      () => getOrderById(orderId),
    ).catch(() => null);
    orderCache.set(key, pending);
    return pending;
  };

  const rows = await Promise.all(
    lines.map(async (line) => {
      const order = await loadOrder(line.storeId, line.orderId);
      const orderItem = order?.line_items?.find(
        (item) => Number(item.id) === line.lineItemId,
      );
      const productName =
        String(orderItem?.name ?? "").trim() || `Product #${line.productId}`;
      const availableSizes = Array.from(
        sizesByProduct.get(`${line.storeId}:${line.productId}`) ?? [],
      ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      return {
        id: line.id,
        storeId: line.storeId,
        orderId: line.orderId,
        orderNumber: String(order?.number ?? line.orderId),
        orderStatus: String(order?.status ?? ""),
        lineItemId: line.lineItemId,
        productId: line.productId,
        productName,
        quantity: Math.max(0, Math.round(Number(orderItem?.quantity) || 0)),
        availableSizes,
      } satisfies SizeReviewRow;
    }),
  );
  return rows;
}

export async function resolveSizeReviewLine(
  lineId: number,
  input: {
    size: string;
    actorName?: string;
    actorId?: string;
    actorRole?: string;
  },
): Promise<{
  id: number;
  orderId: number;
  lineItemId: number;
  productId: number;
  size: string;
  adjustments: number;
}> {
  const storeId = await resolveReviewStoreId({
    id: input.actorId,
    role: input.actorRole,
  });
  if (!storeId) {
    throw createAppError("Size review line not found.", 404);
  }
  const line = await prisma.orderStockLine.findFirst({
    where: { id: lineId, storeId },
  });
  if (!line) {
    throw createAppError("Size review line not found.", 404);
  }
  if (!line.needsReview) {
    throw createAppError("This order line already has a resolved size.", 409);
  }
  const size = normalizeSize(input.size);
  if (!size || size === SIZE_NEEDS_REVIEW) {
    throw createAppError(
      "Choose a valid size (for example S, M, L, XL or 2XL).",
      422,
    );
  }

  const order = await runWithStore(
    line.storeId > 0 ? line.storeId : undefined,
    () => getOrderById(line.orderId),
  ).catch(() => null);
  if (!order) {
    throw createAppError(
      `Order #${line.orderId} could not be loaded from WooCommerce.`,
      404,
    );
  }

  await prisma.orderStockLine.update({
    where: { id: line.id },
    data: { size, needsReview: false },
  });

  try {
    const sync = await syncOrderStock(order, {
      storeId: line.storeId,
      actorName: input.actorName ?? "Staff",
      note: `Size review: order #${order.number ?? line.orderId} line ${line.lineItemId} → ${size}`,
    });
    return {
      id: line.id,
      orderId: line.orderId,
      lineItemId: line.lineItemId,
      productId: line.productId,
      size,
      adjustments: sync.adjustments,
    };
  } catch (error) {
    await prisma.orderStockLine
      .update({
        where: { id: line.id },
        data: { size: line.size, needsReview: true },
      })
      .catch(() => undefined);
    throw error;
  }
}

export async function loadVariationAttributesForOrder(
  order: WooOrder,
): Promise<Map<number, VariationAttribute[]>> {
  const result = new Map<number, VariationAttribute[]>();
  const productIds = Array.from(
    new Set(
      (order.line_items ?? [])
        .filter((item) => (Number(item.variation_id) || 0) > 0)
        .map((item) => Number(item.product_id) || 0)
        .filter((id) => id > 0),
    ),
  );
  await Promise.all(
    productIds.map(async (productId) => {
      try {
        const variations = await getProductVariations(productId);
        for (const variation of variations) {
          if (variation.id && Array.isArray(variation.attributes)) {
            result.set(variation.id, variation.attributes);
          }
        }
      } catch {
        // Best-effort; size resolver falls back cleanly.
      }
    }),
  );
  return result;
}

export async function syncOrderStock(
  order: WooOrder,
  options?: {
    storeId?: number | null;
    actorName?: string;
    note?: string;
    statusOverride?: string;
    isDispatchedOverride?: boolean;
  },
): Promise<{
  applied: boolean;
  adjustments: number;
  needsReviewLineIds: number[];
}> {
  const storeId =
    options?.storeId !== undefined
      ? (options.storeId ?? 0)
      : ((await getCurrentStoreId()) ?? 0);
  const orderId = Number(order.id) || 0;
  if (!orderId) {
    return { applied: false, adjustments: 0, needsReviewLineIds: [] };
  }

  const productIds = Array.from(
    new Set(
      (order.line_items ?? [])
        .map((item) => Number(item.product_id) || 0)
        .filter((id) => id > 0),
    ),
  );

  // Detect sized products (those that already have any non-empty size row in ErpProductMeta).
  const sizedRows =
    productIds.length > 0
      ? await prisma.erpProductMeta.findMany({
          where: {
            storeId,
            productId: { in: productIds },
            size: { not: "" },
          },
          select: { productId: true },
        })
      : [];
  const sizedProductIds = new Set(sizedRows.map((row) => row.productId));

  // Resolve variation attributes only when needed.
  const hasVariationNeedingLookup = (order.line_items ?? []).some(
    (item) => (Number(item.variation_id) || 0) > 0,
  );
  const variationAttributesById = hasVariationNeedingLookup
    ? await loadVariationAttributesForOrder(order)
    : undefined;

  const resolvedLines = resolveAllOrderLineSizes(order, {
    variationAttributesById,
    sizedProductIds,
  }).filter((line) => line.productId > 0);

  const incomingLines = resolvedLines.map((line) => ({
    lineItemId: line.lineItemId,
    productId: line.productId,
    name: line.name,
    sku: line.sku,
    quantity: line.quantity,
    size: line.resolved.size,
    needsReview: line.resolved.needsReview,
  }));

  const booking = await prisma.courierBooking.findFirst({
    where: { storeId, orderId },
    orderBy: { updatedAt: "desc" },
    select: { lastStatus: true },
  });
  const isDispatched =
    options?.isDispatchedOverride !== undefined
      ? options.isDispatchedOverride
      : isDispatchedCourierStatus(booking?.lastStatus);
  const status = options?.statusOverride ?? String(order.status ?? "");

  const postTxLogs: Array<{
    productId: number;
    productName: string;
    sku?: string;
    size: string;
    type: string;
    quantity: number;
    before: number;
    after: number;
  }> = [];

  const planResult = await prisma.$transaction(
    async (tx) => {
      // Serialize concurrent webhooks/updates for the same (storeId, orderId).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-stock:${storeId}:${orderId}`}))`;

      const existingLines = await tx.$queryRaw<
        Array<{
          id: number;
          lineItemId: number;
          productId: number;
          size: string;
          outQty: number;
          returnedQty: number;
          needsReview: boolean;
        }>
      >`SELECT id, "lineItemId", "productId", size, "outQty", "returnedQty", "needsReview" FROM "OrderStockLine" WHERE "storeId" = ${storeId} AND "orderId" = ${orderId} FOR UPDATE`;

      const plan = planOrderStockSync({
        status,
        isDispatched,
        existingLines,
        incomingLines,
      });

      // Apply stock differences with row locks on ErpProductMeta.
      for (const adj of plan.adjustments) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${storeId}:${adj.productId}:${adj.size}`}))`;
        const metaRows = await tx.$queryRaw<
          Array<{ id: number; size: string; stock: number; cost: number }>
        >`SELECT id, size, stock, cost FROM "ErpProductMeta" WHERE "storeId" = ${storeId} AND "productId" = ${adj.productId} FOR UPDATE`;

        const row = metaRows.find(
          (r) => normalizeSize(r.size) === adj.size,
        );
        const siblingCost =
          metaRows.find((r) => r.cost > 0)?.cost ??
          metaRows[0]?.cost ??
          0;
        const before = row?.stock ?? DEFAULT_ERP_STOCK;
        // delta > 0 means deduct; delta < 0 means restore.
        // Negative stock is allowed and intentionally never clamped to 0.
        const after = before - adj.delta;

        if (row) {
          await tx.erpProductMeta.update({
            where: { id: row.id },
            data: { stock: after },
          });
        } else {
          await tx.erpProductMeta.create({
            data: {
              storeId,
              productId: adj.productId,
              size: adj.size,
              stock: after,
              cost: siblingCost,
              source: "auto",
            },
          });
        }

        postTxLogs.push({
          productId: adj.productId,
          productName: adj.productName,
          sku: adj.sku,
          size: adj.size,
          type: adj.reason,
          quantity: Math.abs(adj.delta),
          before,
          after,
        });
      }

      // Persist updated OrderStockLine rows.
      for (const line of plan.upserts) {
        await tx.orderStockLine.upsert({
          where: {
            storeId_orderId_lineItemId: {
              storeId,
              orderId,
              lineItemId: line.lineItemId,
            },
          },
          update: {
            productId: line.productId,
            size: line.size,
            outQty: line.outQty,
            returnedQty: line.returnedQty,
            needsReview: line.needsReview,
          },
          create: {
            storeId,
            orderId,
            lineItemId: line.lineItemId,
            productId: line.productId,
            size: line.size,
            outQty: line.outQty,
            returnedQty: line.returnedQty,
            needsReview: line.needsReview,
          },
        });
      }

      return plan;
    },
    { timeout: 30_000 },
  );

  for (const log of postTxLogs) {
    await recordStockMovement({
      storeId,
      productId: log.productId,
      size: log.size,
      productName: log.productName,
      direction: log.type === "order_deduct" ? "out" : "in",
      type: log.type,
      quantity: log.quantity,
      beforeQty: log.before,
      afterQty: log.after,
      orderId,
      actorName: options?.actorName ?? "System",
      note:
        options?.note ??
        `WooCommerce order #${order.number ?? orderId} → ${status}`,
    });

    await syncLowStock({
      storeId,
      productId: log.productId,
      size: log.size,
      productName: log.productName || `Product #${log.productId}`,
      sku: log.sku ?? null,
      stock: log.after,
      threshold: LOW_STOCK_FALLBACK,
    });
  }

  return {
    applied: postTxLogs.length > 0,
    adjustments: postTxLogs.length,
    needsReviewLineIds: planResult.skippedReviewLineIds,
  };
}
