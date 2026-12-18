import { prisma } from "../../prisma";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import type { WooOrder } from "../../types";
import {
  recordStockMovement,
  syncLowStock,
} from "../inventory/inventory.service";
import { getCurrentStoreId } from "../stores/stores.service";

export const DEFAULT_ERP_STOCK = 10;

const RESTOCK_STATUSES = new Set(["cancelled", "failed", "trash"]);

export function isRestockStatus(status?: string | null): boolean {
  return Boolean(status && RESTOCK_STATUSES.has(status));
}

export async function getErpProductMetaMap(productIds: number[]) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const ids = Array.from(new Set(productIds.filter((id) => id > 0)));
  if (ids.length === 0) {
    return new Map<number, { stock: number; cost: number }>();
  }

  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId, productId: { in: ids } },
    select: { productId: true, stock: true, cost: true },
  });

  return new Map(
    rows.map((row) => [row.productId, { stock: row.stock, cost: row.cost }]),
  );
}

export async function getErpProductStock(productId: number): Promise<number> {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const row = await prisma.erpProductMeta.findUnique({
    where: { storeId_productId: { storeId, productId } },
    select: { stock: true },
  });
  return row?.stock ?? DEFAULT_ERP_STOCK;
}

export async function getErpOutOfStockProductIds(): Promise<number[]> {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId, stock: { lte: 0 } },
    select: { productId: true },
  });
  return Array.from(new Set(rows.map((row) => row.productId)));
}

export async function changeErpProductStock(input: {
  productId: number;
  productName?: string | null;
  sku?: string | null;
  mode: "in" | "out" | "set";
  quantity: number;
  type?: string;
  orderId?: number | null;
  actorId?: string | null;
  actorName?: string | null;
  note?: string | null;
}) {
  const productId = Number(input.productId);
  const quantity = Math.abs(Number(input.quantity) || 0);
  if (!productId || productId <= 0 || quantity <= 0) {
    return { productId, before: 0, after: 0 };
  }

  const storeId = (await getCurrentStoreId()) ?? 0;
  const { before, after } = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${productId})`;
      const row = await tx.erpProductMeta.findUnique({
        where: { storeId_productId: { storeId, productId } },
      });
      const previous = row?.stock ?? DEFAULT_ERP_STOCK;
      const next =
        input.mode === "set"
          ? quantity
          : input.mode === "in"
            ? previous + quantity
            : Math.max(0, previous - quantity);

      if (row) {
        await tx.erpProductMeta.update({
          where: { storeId_productId: { storeId, productId } },
          data: { stock: next },
        });
      } else {
        await tx.erpProductMeta.create({
          data: {
            storeId,
            productId,
            stock: next,
            cost: 0,
            source: "manual",
          },
        });
      }

      return { before: previous, after: next };
    },
    { timeout: 30_000 },
  );

  await recordStockMovement({
    productId,
    productName: input.productName ?? null,
    direction: input.mode === "in" ? "in" : input.mode === "out" ? "out" : "adjust",
    type: input.type ?? (input.mode === "in" ? "in" : input.mode === "out" ? "out" : "adjust"),
    quantity,
    beforeQty: before,
    afterQty: after,
    orderId: input.orderId ?? null,
    actorId: input.actorId ?? null,
    actorName: input.actorName ?? null,
    note: input.note ?? null,
  });

  await syncLowStock({
    productId,
    productName: input.productName ?? `Product #${productId}`,
    sku: input.sku ?? null,
    stock: after,
    threshold: LOW_STOCK_FALLBACK,
  });

  return { productId, before, after };
}

export async function applyOrderStockForStatus(
  order: WooOrder,
  previousStatus: string | null,
  nextStatus: string,
) {
  const storeId = await getCurrentStoreId();
  const items = (order.line_items ?? [])
    .map((item) => ({
      productId: Number(item.product_id) || 0,
      quantity: Number(item.quantity) || 0,
      name: item.name ?? "",
      sku: item.sku ?? null,
    }))
    .filter((item) => item.productId > 0 && item.quantity > 0);

  if (items.length === 0) return { applied: false };

  const nextRestock = isRestockStatus(nextStatus);
  const previousRestock = isRestockStatus(previousStatus);

  let mode: "in" | "out" | null = null;

  if (nextRestock) {
    if (previousRestock) return { applied: false };
    const deducted = await prisma.stockLog.findFirst({
      where: {
        storeId,
        orderId: order.id,
        type: "order_deduct",
      },
      select: { id: true },
    });
    if (!deducted) return { applied: false };
    const alreadyRestocked = await prisma.stockLog.findFirst({
      where: {
        storeId,
        orderId: order.id,
        type: { in: ["order_restock", "return_restock"] },
      },
      select: { id: true },
    });
    if (alreadyRestocked) return { applied: false };
    mode = "in";
  } else if (previousRestock) {
    mode = "out";
  } else if (previousStatus === null) {
    const deducted = await prisma.stockLog.findFirst({
      where: {
        storeId,
        orderId: order.id,
        type: "order_deduct",
      },
      select: { id: true },
    });
    if (deducted) return { applied: false };
    mode = "out";
  } else {
    return { applied: false };
  }

  const type = mode === "in" ? "order_restock" : "order_deduct";
  for (const item of items) {
    await changeErpProductStock({
      productId: item.productId,
      productName: item.name,
      sku: item.sku,
      mode,
      quantity: item.quantity,
      type,
      orderId: order.id,
      actorName: "System",
      note: `WooCommerce order #${order.number ?? order.id} → ${nextStatus}`,
    });
  }

  return { applied: true, mode };
}
