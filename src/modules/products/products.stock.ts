import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { LOW_STOCK_FALLBACK } from "../../utils/product-options";
import { normalizeSize } from "../../utils/size-resolver";
import {
  recordStockMovement,
  syncLowStock,
} from "../inventory/inventory.service";
import { getCurrentStoreId } from "../stores/stores.service";

// UPDATE 1: Default stock for a new ErpProductMeta row (including a new size)
// is 10 until staff sets the real quantity. A sized product's "" row stays 0
// and is never counted in totals.
export const DEFAULT_ERP_STOCK = 10;

export interface SizeStockRow {
  size: string;
  stock: number;
  cost: number;
}

export interface ProductMetaSummary {
  stock: number;
  cost: number;
  isSized: boolean;
  sizes: SizeStockRow[];
}

export function summarizeProductMetaRows(
  rows: Array<{ size: string; stock: number; cost: number }>,
): ProductMetaSummary {
  if (rows.length === 0) {
    return {
      stock: DEFAULT_ERP_STOCK,
      cost: 0,
      isSized: false,
      sizes: [],
    };
  }
  const normalizedRows = rows.map((row) => ({
    ...row,
    size: normalizeSize(row.size),
  }));
  const sizedRows = normalizedRows
    .filter((row) => row.size !== "")
    .sort((a, b) => a.size.localeCompare(b.size));
  const legacyUnsizedRows = normalizedRows.filter(
    (row) => row.size === "" && row.stock !== 0,
  );
  const isSized = sizedRows.length > 0;
  const counted = isSized
    ? [...sizedRows, ...legacyUnsizedRows]
    : normalizedRows;
  const totalStock = counted.reduce((sum, row) => sum + row.stock, 0);
  const cost =
    counted.find((row) => row.cost > 0)?.cost ??
    normalizedRows.find((row) => row.cost > 0)?.cost ??
    counted[0]?.cost ??
    0;
  const sizes = (isSized ? counted : normalizedRows)
    .map((row) => ({ ...row, cost }))
    .sort((a, b) => a.size.localeCompare(b.size));

  return {
    stock: totalStock,
    cost,
    isSized,
    sizes,
  };
}

export async function getErpProductMetaMap(productIds: number[]) {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const ids = Array.from(new Set(productIds.filter((id) => id > 0)));
  if (ids.length === 0) {
    return new Map<number, ProductMetaSummary>();
  }

  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId, productId: { in: ids } },
    select: { productId: true, size: true, stock: true, cost: true },
    orderBy: [{ productId: "asc" }, { size: "asc" }],
  });

  const grouped = new Map<number, SizeStockRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.productId) ?? [];
    list.push({ size: row.size, stock: row.stock, cost: row.cost });
    grouped.set(row.productId, list);
  }

  const map = new Map<number, ProductMetaSummary>();
  for (const [productId, group] of grouped.entries()) {
    map.set(productId, summarizeProductMetaRows(group));
  }
  return map;
}

export async function getErpProductStock(
  productId: number,
  size = "",
): Promise<number> {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const normalizedSize = normalizeSize(size);
  if (normalizedSize) {
    const rows = await prisma.erpProductMeta.findMany({
      where: { storeId, productId },
      select: { size: true, stock: true },
    });
    const row = rows.find((item) => normalizeSize(item.size) === normalizedSize);
    return row?.stock ?? DEFAULT_ERP_STOCK;
  }

  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId, productId },
    select: { size: true, stock: true, cost: true },
  });
  return summarizeProductMetaRows(rows).stock;
}

export async function getErpOutOfStockProductIds(): Promise<number[]> {
  const storeId = (await getCurrentStoreId()) ?? 0;
  const rows = await prisma.erpProductMeta.findMany({
    where: { storeId },
    select: { productId: true, size: true, stock: true, cost: true },
  });
  const grouped = new Map<number, SizeStockRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.productId) ?? [];
    list.push({ size: row.size, stock: row.stock, cost: row.cost });
    grouped.set(row.productId, list);
  }
  const outIds: number[] = [];
  for (const [productId, group] of grouped.entries()) {
    const summary = summarizeProductMetaRows(group);
    if (summary.stock <= 0 || summary.sizes.some((r) => r.stock <= 0)) {
      outIds.push(productId);
    }
  }
  return outIds;
}

export async function changeErpProductStock(input: {
  storeId?: number;
  productId: number;
  size?: string | null;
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
  const size = normalizeSize(input.size ?? "");
  const rawQty = Number(input.quantity);
  const quantity =
    input.mode === "set"
      ? Math.round(Number.isFinite(rawQty) ? rawQty : 0)
      : Math.abs(Math.round(Number.isFinite(rawQty) ? rawQty : 0));

  if (!productId || productId <= 0 || (input.mode !== "set" && quantity <= 0)) {
    return { productId, size, before: 0, after: 0 };
  }

  const storeId =
    input.storeId !== undefined
      ? input.storeId
      : ((await getCurrentStoreId()) ?? 0);

  const { before, after } = await prisma.$transaction(
    async (tx) => {
      const lockKey = `${storeId}:${productId}:${size}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      // Lock existing product rows so concurrent size/product changes serialize.
      const existingRows = await tx.$queryRaw<
        Array<{ id: number; size: string; stock: number; cost: number }>
      >`SELECT id, size, stock, cost FROM "ErpProductMeta" WHERE "storeId" = ${storeId} AND "productId" = ${productId} FOR UPDATE`;

      const row = existingRows.find((r) => normalizeSize(r.size) === size);
      const blankRow = existingRows.find(
        (r) => normalizeSize(r.size) === "",
      );
      if (size !== "" && blankRow && blankRow.stock !== 0) {
        throw createAppError(
          `This product has ${blankRow.stock} unsized unit(s). Split that stock across the real sizes and set the unsized row to 0 before saving size stock.`,
          409,
        );
      }
      const siblingCost =
        existingRows.find((r) => r.cost > 0)?.cost ??
        existingRows[0]?.cost ??
        0;
      const previous = row?.stock ?? DEFAULT_ERP_STOCK;
      // Negative stock is allowed; never clamp a deduction to 0.
      const next =
        input.mode === "set"
          ? quantity
          : input.mode === "in"
            ? previous + quantity
            : previous - quantity;

      if (row) {
        await tx.erpProductMeta.update({
          where: { id: row.id },
          data: { stock: next },
        });
      } else {
        await tx.erpProductMeta.create({
          data: {
            storeId,
            productId,
            size,
            stock: next,
            cost: siblingCost,
            source: "manual",
          },
        });
      }

      return { before: previous, after: next };
    },
    { timeout: 30_000 },
  );

  await recordStockMovement({
    storeId,
    productId,
    size,
    productName: input.productName ?? null,
    direction:
      input.mode === "in" ? "in" : input.mode === "out" ? "out" : "adjust",
    type:
      input.type ??
      (input.mode === "in" ? "in" : input.mode === "out" ? "out" : "adjust"),
    quantity,
    beforeQty: before,
    afterQty: after,
    orderId: input.orderId ?? null,
    actorId: input.actorId ?? null,
    actorName: input.actorName ?? null,
    note: input.note ?? null,
  });

  await syncLowStock({
    storeId,
    productId,
    size,
    productName: input.productName ?? `Product #${productId}`,
    sku: input.sku ?? null,
    stock: after,
    threshold: LOW_STOCK_FALLBACK,
  });

  return { productId, size, before, after };
}
