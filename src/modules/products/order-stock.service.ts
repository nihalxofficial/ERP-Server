import { prisma } from "../../prisma";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import {
  normalizeSize,
  resolveAllOrderLineSizes,
  type VariationAttribute,
} from "../../utils/size-resolver";
import { getProductVariations } from "../../utils/woocommerce";
import type { WooOrder } from "../../types";
import { recordStockMovement, syncLowStock } from "../inventory/inventory.service";
import { getCurrentStoreId } from "../stores/stores.service";
import { DEFAULT_ERP_STOCK } from "./products.stock";
import {
  isDispatchedCourierStatus,
  planOrderStockSync,
} from "./order-stock";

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
        const siblingCost = metaRows[0]?.cost ?? 0;
        const before = row?.stock ?? DEFAULT_ERP_STOCK;
        // delta > 0 means deduct; delta < 0 means restore.
        const after = Math.max(0, before - adj.delta);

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

        // Update 1: sized product's "" row stays at 0.
        if (adj.size !== "") {
          const blankRow = metaRows.find((r) => r.size === "");
          if (blankRow && blankRow.stock !== 0) {
            await tx.erpProductMeta.update({
              where: { id: blankRow.id },
              data: { stock: 0 },
            });
          }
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
