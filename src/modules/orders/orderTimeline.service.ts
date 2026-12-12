import { prisma } from "../../prisma";
import { getCurrentStoreId } from "../stores/stores.service";

export interface TimelineInput {
  orderId: number;
  storeId?: number | null;
  type: string;
  actor?: string | null;
  message: string;
}

// Append a tracking-updates entry for an order. Best-effort: never blocks the
// action that produced it.
export async function recordOrderTimeline(input: TimelineInput) {
  if (!input.orderId) return;
  const storeId = input.storeId ?? (await getCurrentStoreId());
  await prisma.orderTimeline
    .create({
      data: {
        orderId: input.orderId,
        storeId,
        type: input.type,
        actor: input.actor?.trim() || "System",
        message: input.message,
      },
    })
    .catch(() => undefined);
}

export async function listOrderTimeline(orderId: number) {
  const storeId = await getCurrentStoreId();
  return prisma.orderTimeline.findMany({
    where: { orderId, ...(storeId ? { storeId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}
