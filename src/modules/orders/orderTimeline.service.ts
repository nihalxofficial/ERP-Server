import { prisma } from "../../prisma";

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
  await prisma.orderTimeline
    .create({
      data: {
        orderId: input.orderId,
        storeId: input.storeId ?? null,
        type: input.type,
        actor: input.actor?.trim() || "System",
        message: input.message,
      },
    })
    .catch(() => undefined);
}

export async function listOrderTimeline(orderId: number) {
  return prisma.orderTimeline.findMany({
    where: { orderId },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}
