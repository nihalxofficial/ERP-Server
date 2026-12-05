import type { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../prisma";

const ROLES = ["user", "employee", "admin"];
const STATUSES = ["active", "suspended"];
const SORTS = ["newest", "oldest", "name-asc", "name-desc", "role-asc"];
const PER_PAGE = 10;

export interface UserListFilters {
  q: string;
  role: string;
  status: string;
  sort: string;
  page: number;
}

function first(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : "";
}

export function normalizeUserFilters(
  query: Record<string, unknown>,
): UserListFilters {
  const page = Number(first(query.page));
  const role = first(query.role);
  const status = first(query.status);
  const sort = first(query.sort);

  return {
    q: first(query.q).trim().slice(0, 100),
    role: ROLES.includes(role) ? role : "all",
    status: STATUSES.includes(status) ? status : "all",
    sort: SORTS.includes(sort) ? sort : "newest",
    page: Number.isFinite(page) && page > 0 ? Math.min(Math.floor(page), 999) : 1,
  };
}

export async function listUsers(rawQuery: Record<string, unknown>) {
  const filters = normalizeUserFilters(rawQuery);

  const where: Prisma.UserWhereInput = {
    ...(filters.q
      ? {
          OR: [
            { name: { contains: filters.q, mode: "insensitive" } },
            { email: { contains: filters.q, mode: "insensitive" } },
            { phone: { contains: filters.q, mode: "insensitive" } },
            { employeeCode: { contains: filters.q, mode: "insensitive" } },
          ],
        }
      : {}),
    ...(filters.role !== "all" ? { role: filters.role } : {}),
    ...(filters.status !== "all" ? { status: filters.status } : {}),
  };

  let orderBy:
    | Prisma.UserOrderByWithRelationInput
    | Prisma.UserOrderByWithRelationInput[] = { createdAt: "desc" };
  if (filters.sort === "oldest") orderBy = { createdAt: "asc" };
  if (filters.sort === "name-asc") orderBy = { name: "asc" };
  if (filters.sort === "name-desc") orderBy = { name: "desc" };
  if (filters.sort === "role-asc") orderBy = [{ role: "asc" }, { name: "asc" }];

  const [totalResults, roleGroups] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.groupBy({ by: ["role"], _count: { _all: true } }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  const page = Math.min(filters.page, totalPages);
  const users = await prisma.user.findMany({
    where,
    orderBy,
    skip: (page - 1) * PER_PAGE,
    take: PER_PAGE,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      status: true,
      phone: true,
      department: true,
      designation: true,
      employeeCode: true,
      createdAt: true,
      lastLoginAt: true,
    },
  });

  const counts = new Map(
    roleGroups.map((group) => [group.role, group._count._all]),
  );
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);

  return {
    users: users.map((user) => ({
      ...user,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    })),
    filters: { ...filters, page },
    page,
    perPage: PER_PAGE,
    totalPages,
    totalResults,
    stats: {
      total,
      admins: counts.get("admin") ?? 0,
      employees: counts.get("employee") ?? 0,
      users: counts.get("user") ?? 0,
    },
  };
}

export async function updateUserRole(id: string, role: string) {
  if (!["user", "employee"].includes(role)) {
    throw new Error("Only User and Employee roles can be assigned.");
  }

  const target = await prisma.user.findUnique({
    where: { id },
    select: { role: true },
  });

  if (!target) {
    throw new Error("User not found.");
  }

  if (target.role === "admin") {
    throw new Error("Admin roles cannot be changed.");
  }

  return prisma.user.update({
    where: { id },
    data: { role },
    select: { id: true, role: true },
  });
}
