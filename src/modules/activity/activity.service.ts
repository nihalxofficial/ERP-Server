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

  return {
    items: items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
    })),
    filters: { domain, q, page: currentPage },
    page: currentPage,
    perPage,
    totalPages,
    totalResults,
  };
}


