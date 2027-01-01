import { prisma } from "../../prisma";
import { getCurrentStoreId } from "../stores/stores.service";

const PER_PAGE = 20;

function first(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : "";
}

export async function recordStockMovement(input: {
  storeId?: number | null;
  productId: number;
  variationId?: number | null;
  size?: string | null;
  productName?: string | null;
  direction: string;
  quantity: number;
  beforeQty?: number | null;
  afterQty?: number | null;
  beforePrice?: number | null;
  afterPrice?: number | null;
  orderId?: number | null;
  actorId?: string | null;
  actorName?: string | null;
  note?: string | null;
  type?: string;
}) {
  const storeId =
    input.storeId !== undefined ? input.storeId : await getCurrentStoreId();
  return prisma.stockLog.create({
    data: {
      storeId,
      productId: input.productId,
      variationId: input.variationId ?? null,
      size: String(input.size ?? "").trim(),
      productName: input.productName ?? null,
      type: input.type ?? input.direction,
      quantity: input.quantity,
      beforeQty: input.beforeQty ?? null,
      afterQty: input.afterQty ?? null,
      beforePrice: input.beforePrice ?? null,
      afterPrice: input.afterPrice ?? null,
      orderId: input.orderId ?? null,
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      note: input.note ?? null,
    },
  });
}

export async function syncLowStock(input: {
  storeId?: number | null;
  productId: number;
  variationId?: number | null;
  size?: string | null;
  productName: string;
  sku?: string | null;
  stock: number;
  threshold: number;
}) {
  const storeId =
    input.storeId !== undefined ? input.storeId : await getCurrentStoreId();
  const size = String(input.size ?? "").trim();
  const alertKey = `${storeId ?? 0}:${input.productId}:${size || input.variationId || 0}`;
  const key = {
    productId: input.productId,
    variationId: input.variationId ?? null,
    size,
  };

  if (input.threshold > 0 && input.stock <= input.threshold) {
    return prisma.lowStockAlert.upsert({
      where: { alertKey },
      update: {
        status: "open",
        stock: input.stock,
        threshold: input.threshold,
        productName: input.productName,
        sku: input.sku ?? null,
      },
      create: {
        ...key,
        storeId,
        alertKey,
        productName: input.productName,
        sku: input.sku ?? null,
        stock: input.stock,
        threshold: input.threshold,
      },
    });
  }

  await prisma.lowStockAlert.updateMany({
    where: { alertKey, status: "open" },
    data: { status: "resolved", stock: input.stock },
  });
  return null;
}

export async function listLowStockAlerts(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const status = first(query.status);
  const pageRaw = Number(first(query.page));
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;

  const storeId = await getCurrentStoreId();
  const where = {
    ...(storeId ? { storeId } : {}),
    ...(q
      ? {
          OR: [
            { productName: { contains: q, mode: "insensitive" as const } },
            { sku: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(["open", "resolved"].includes(status) ? { status } : {}),
  };

  const totalResults = await prisma.lowStockAlert.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.lowStockAlert.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (currentPage - 1) * PER_PAGE,
    take: PER_PAGE,
  });

  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    })),
    filters: {
      q,
      status: ["open", "resolved"].includes(status) ? status : "all",
      page: currentPage,
    },
    page: currentPage,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
  };
}
