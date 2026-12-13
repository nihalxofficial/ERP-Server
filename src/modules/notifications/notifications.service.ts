import { prisma } from "../../prisma";

export async function notifyEvent(input: {
  storeId?: number | null;
  type: string;
  title: string;
  message: string;
  link: string;
  eventKey: string;
  userIds?: string[];
}) {
  const storeId = input.storeId ?? null;

  let recipients = input.userIds ?? null;
  if (!recipients) {
    const admins = await prisma.user.findMany({
      where: { role: "admin" },
      select: { id: true },
    });
    const employees = storeId
      ? await prisma.userStore.findMany({
          where: { storeId },
          select: { userId: true },
        })
      : [];
    recipients = Array.from(
      new Set([
        ...admins.map((row) => row.id),
        ...employees.map((row) => row.userId),
      ]),
    );
  }

  if (!recipients || recipients.length === 0) return;

  await prisma.userNotification
    .createMany({
      data: recipients.map((userId) => ({
        userId,
        storeId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link,
        eventKey: input.eventKey,
      })),
      skipDuplicates: true,
    })
    .catch(() => undefined);
}

function storeFilter(storeIds?: number[]) {
  if (!storeIds) return {};
  if (storeIds.length === 0) return { storeId: null };
  return { OR: [{ storeId: { in: storeIds } }, { storeId: null }] };
}

export async function listNotifications(
  userId: string,
  page = 1,
  perPage = 7,
  storeIds?: number[],
) {
  const currentPage = Math.max(1, page);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const where = {
    userId,
    createdAt: { gte: since },
    ...storeFilter(storeIds),
  };

  const [rows, total] = await Promise.all([
    prisma.userNotification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (currentPage - 1) * perPage,
      take: perPage,
    }),
    prisma.userNotification.count({ where }),
  ]);

  return {
    rows: rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    })),
    page: currentPage,
    perPage,
    total,
    totalPages: Math.max(1, Math.ceil(total / perPage)),
  };
}

export async function unreadNotificationCount(
  userId: string,
  storeIds?: number[],
) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  return prisma.userNotification.count({
    where: {
      userId,
      isRead: false,
      createdAt: { gte: since },
      ...storeFilter(storeIds),
    },
  });
}

export async function markNotificationRead(userId: string, id: number) {
  await prisma.userNotification.updateMany({
    where: { id, userId },
    data: { isRead: true },
  });
  return { ok: true };
}

export async function markAllNotificationsRead(
  userId: string,
  storeIds?: number[],
) {
  const result = await prisma.userNotification.updateMany({
    where: { userId, isRead: false, ...storeFilter(storeIds) },
    data: { isRead: true },
  });
  return { updated: result.count };
}