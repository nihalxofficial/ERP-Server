import { prisma } from "../../prisma";

const PER_PAGE = 30;

function first(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : "";
}

export async function listActivityLogs(
  domain = "all",
  limit = PER_PAGE,
  query: Record<string, unknown> = {},
) {
  const q = first(query.q).trim().slice(0, 100);
  const date = first(query.date);
  const pageRaw = Number(first(query.page));
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const where = {
    ...(domain !== "all" ? { entity: domain } : {}),
    ...(q
      ? {
          OR: [
            { action: { contains: q, mode: "insensitive" as const } },
            { actor: { contains: q, mode: "insensitive" as const } },
            { entityId: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? {
          createdAt: {
            gte: new Date(`${date}T00:00:00.000Z`),
            lte: new Date(`${date}T23:59:59.999Z`),
          },
        }
      : {}),
  };
  const perPage = Math.min(Math.max(limit, 1), 100);
  const totalResults = await prisma.activityLog.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalResults / perPage));
  const currentPage = Math.min(page, totalPages);
  const items = await prisma.activityLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (currentPage - 1) * perPage,
    take: perPage,
  });

  const actorIds = [
    ...new Set(
      items
        .map((item) => item.actorId)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const actors =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true, email: true, role: true },
        })
      : [];
  const actorMap = new Map(actors.map((actor) => [actor.id, actor]));

  return {
    items: items.map((item) => {
      const actor = item.actorId ? actorMap.get(item.actorId) : undefined;
      return {
        ...item,
        actor: actor?.name || actor?.email || item.actor,
        actorRole: actor?.role || item.actorRole,
        createdAt: item.createdAt.toISOString(),
      };
    }),
    filters: { domain, q, date, page: currentPage },
    page: currentPage,
    perPage,
    totalPages,
    totalResults,
  };
}


