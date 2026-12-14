import type { Prisma } from "../../generated/prisma/client";
import { createAppError } from "../../middlewares/errorHandler";
import { prisma } from "../../prisma";
import { getCurrentStoreId } from "../stores/stores.service";
import { dateKeyInTimeZone, zonedDayRange } from "../../utils/timezone";

const ROLES = ["user", "employee", "admin"];
const STATUSES = ["active", "suspended"];
const SORTS = ["newest", "oldest", "name-asc", "name-desc", "role-asc"];
const PER_PAGE = 20;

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

function normalizeUserFilters(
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

  const [totalResults, roleGroups, statusGroups] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.groupBy({ by: ["role"], _count: { _all: true } }),
    prisma.user.groupBy({ by: ["status"], _count: { _all: true } }),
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
      sessions: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { createdAt: true },
      },
    },
  });

  const userIds = users.map((user) => user.id);
  const [orderAssignGroups, customerAssignGroups] = await Promise.all([
    prisma.orderAssignment.groupBy({
      by: ["assigneeId"],
      where: { assigneeId: { in: userIds } },
      _count: { _all: true },
    }),
    prisma.customerAssignment.groupBy({
      by: ["assigneeId"],
      where: { assigneeId: { in: userIds } },
      _count: { _all: true },
    }),
  ]);
  const orderAssignMap = new Map(
    orderAssignGroups.map((group) => [group.assigneeId, group._count._all]),
  );
  const customerAssignMap = new Map(
    customerAssignGroups.map((group) => [group.assigneeId, group._count._all]),
  );

  const counts = new Map(
    roleGroups.map((group) => [group.role, group._count._all]),
  );
  const statusCounts = new Map(
    statusGroups.map((group) => [group.status, group._count._all]),
  );
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);

  return {
users: users.map(({ sessions, ...user }) => ({
      ...user,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt:
        (user.lastLoginAt ?? sessions[0]?.createdAt)?.toISOString() ?? null,
      orderAssignments: orderAssignMap.get(user.id) ?? 0,
      customerAssignments: customerAssignMap.get(user.id) ?? 0,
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
      active: statusCounts.get("active") ?? 0,
      suspended: statusCounts.get("suspended") ?? 0,
    },
  };
}

export async function updateUserRole(
  id: string,
  role: string,
  actorId?: string,
) {
  if (!["user", "employee"].includes(role)) {
    throw createAppError("Only User and Employee roles can be assigned.", 422);
  }
  if (actorId && actorId === id) {
    throw createAppError("You cannot change your own role.", 403);
  }

  const target = await prisma.user.findUnique({
    where: { id },
    select: { role: true },
  });

  if (!target) {
    throw createAppError("User not found.", 404);
  }

  if (target.role === "admin") {
    throw createAppError("Admin roles cannot be changed.", 403);
  }

  return prisma.user.update({
    where: { id },
    data: { role },
    select: { id: true, role: true },
  });
}

export async function updateOwnProfile(
  userId: string,
  input: {
    name?: string;
    phone?: string;
    department?: string;
    designation?: string;
  },
) {
  const data: Record<string, string | null> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 2 || name.length > 80) {
      throw createAppError("Name must be 2-80 characters.", 422);
    }
    data.name = name;
  }
  if (input.phone !== undefined) data.phone = input.phone.trim() || null;
  if (input.department !== undefined)
    data.department = input.department.trim() || null;
  if (input.designation !== undefined)
    data.designation = input.designation.trim() || null;

  const user = await prisma.user.update({
    where: { id: userId },
    data,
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
    },
  });

  return user;
}

// Deletes the Better Auth account (sessions, credentials, user) plus the app
// rows that belong to that user. Historical logs keep the actor id/name.
export async function deleteUserAccount(
  id: string,
  actor: { id: string; role: string },
) {
  if (actor.role !== "admin") {
    throw createAppError("Only admins can delete accounts.", 403);
  }
  if (actor.id === id) {
    throw createAppError("You cannot delete your own account.", 403);
  }

  const target = await prisma.user.findUnique({
    where: { id },
    select: { email: true, role: true },
  });
  if (!target) throw createAppError("User not found.", 404);
  if (target.role === "admin") {
    throw createAppError("Admin accounts cannot be deleted here.", 403);
  }

  await prisma.$transaction([
    prisma.session.deleteMany({ where: { userId: id } }),
    prisma.account.deleteMany({ where: { userId: id } }),
    prisma.verification.deleteMany({ where: { identifier: target.email } }),
    prisma.userPermission.deleteMany({ where: { userId: id } }),
    prisma.userStore.deleteMany({ where: { userId: id } }),
    prisma.userNotification.deleteMany({ where: { userId: id } }),
    prisma.userAttendance.deleteMany({ where: { userId: id } }),
    prisma.employeeTask.deleteMany({ where: { userId: id } }),
    prisma.orderAssignment.deleteMany({ where: { assigneeId: id } }),
    prisma.customerAssignment.deleteMany({ where: { assigneeId: id } }),
    prisma.user.delete({ where: { id } }),
  ]);

  return { id };
}

export async function updateUserDetails(
  id: string,
  input: {
    name?: string;
    phone?: string;
    department?: string;
    designation?: string;
    employeeCode?: string;
    status?: string;
  },
  actor?: { id?: string; name?: string; role?: string },
) {
  const target = await prisma.user.findUnique({
    where: { id },
    select: { role: true },
  });
  if (!target) throw createAppError("User not found.", 404);
  if (target.role === "admin") {
    throw createAppError("Admin profiles cannot be modified here.", 403);
  }
  if (actor?.id === id && input.status && input.status !== "active") {
    throw createAppError("You cannot suspend your own account.", 403);
  }

  const data: Record<string, string | null> = {};
  if (input.name !== undefined) data.name = input.name.trim();
  if (input.phone !== undefined) data.phone = input.phone.trim() || null;
  if (input.department !== undefined)
    data.department = input.department.trim() || null;
  if (input.designation !== undefined)
    data.designation = input.designation.trim() || null;
  if (input.employeeCode !== undefined)
    data.employeeCode = input.employeeCode.trim() || null;
  if (input.status !== undefined) {
    if (!["active", "suspended"].includes(input.status)) {
      throw createAppError("Invalid account status.", 422);
    }
    data.status = input.status;
  }

  const user = await prisma.user.update({ where: { id }, data });
  return user;
}

function todayKey(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export async function listAttendance(query: Record<string, unknown>) {
  const q = first(query.q).trim().slice(0, 100);
  const status = first(query.status);
  const userId = first(query.userId);
  const dateKey = first(query.dateKey) || todayKey();
  const items = await prisma.userAttendance.findMany({
    where: {
      dateKey,
      ...(userId ? { userId } : {}),
      ...(status && status !== "all" ? { status } : {}),
      ...(q
        ? {
            OR: [
              { userId: { contains: q, mode: "insensitive" as const } },
              { note: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: "desc" },
  });

  const userIds = [...new Set(items.map((item) => item.userId))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true, email: true, department: true },
  });
  const userMap = new Map(users.map((user) => [user.id, user]));

  return {
    items: items.map((item) => ({
      ...item,
      checkIn: item.checkIn?.toISOString() ?? null,
      checkOut: item.checkOut?.toISOString() ?? null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      user: userMap.get(item.userId) ?? null,
    })),
    dateKey,
    status: status || "all",
  };
}

export async function exportAttendanceCsv(input: {
  from?: string;
  to?: string;
  userId?: string;
}): Promise<{ filename: string; csv: string }> {
  const isDate = (value?: string) =>
    Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const from = isDate(input.from) ? input.from! : todayKey();
  const to = isDate(input.to) ? input.to! : from;

  const rows = await prisma.userAttendance.findMany({
    where: {
      dateKey: { gte: from, lte: to },
      ...(input.userId ? { userId: input.userId } : {}),
    },
    orderBy: [{ dateKey: "asc" }, { createdAt: "asc" }],
  });

  const userIds = [...new Set(rows.map((row) => row.userId))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true, role: true },
  });
  const userMap = new Map(users.map((user) => [user.id, user]));

  const time = (value: Date | null) =>
    value
      ? new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Dhaka",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(value)
      : "";
  const hours = (checkIn: Date | null, checkOut: Date | null) =>
    checkIn && checkOut
      ? ((checkOut.getTime() - checkIn.getTime()) / 3_600_000).toFixed(2)
      : "";

  const lines: Array<Array<string>> = [
    ["date", "employee/admin", "check-in", "check-out", "hours", "status", "note"],
  ];
  for (const row of rows) {
    const user = userMap.get(row.userId);
    lines.push([
      row.dateKey,
      user ? `${user.name} (${user.role})` : row.userId,
      time(row.checkIn),
      time(row.checkOut),
      hours(row.checkIn, row.checkOut),
      row.status,
      row.note ?? "",
    ]);
  }

  const escape = (value: string) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = lines.map((line) => line.map(escape).join(",")).join("\r\n");

  return { filename: `attendance-${from}-to-${to}.csv`, csv };
}

export async function checkIn(userId: string, note?: string) {
  const dateKey = todayKey();
  const existing = await prisma.userAttendance.findUnique({
    where: { userId_dateKey: { userId, dateKey } },
  });
  if (existing?.checkIn) return existing;
  const actor = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, role: true },
  });
  const record = await prisma.userAttendance.upsert({
    where: { userId_dateKey: { userId, dateKey } },
    update: { checkIn: new Date(), status: "present", note: note?.trim() || null },
    create: {
      userId,
      dateKey,
      checkIn: new Date(),
      status: "present",
      note: note?.trim() || null,
    },
  });
  return record;
}

export async function checkOut(userId: string) {
  const dateKey = todayKey();
  const existing = await prisma.userAttendance.findUnique({
    where: { userId_dateKey: { userId, dateKey } },
  });
  if (!existing) throw createAppError("Check in first.", 400);
  const actor = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, role: true },
  });
  const record = await prisma.userAttendance.update({
    where: { id: existing.id },
    data: { checkOut: new Date() },
  });
  return record;
}

export async function listTasks(query: Record<string, unknown>) {
  const userId = first(query.userId);
  const status = first(query.status);
  const date = first(query.date);
  const items = await prisma.employeeTask.findMany({
    where: {
      ...(userId ? { userId } : {}),
      ...(status && status !== "all" ? { status } : {}),
      ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? {
            createdAt: (() => {
              const range = zonedDayRange(date);
              return { gte: range.start, lte: range.end };
            })(),
          }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return items;
}

export async function createTask(input: {
  userId: string;
  title: string;
  detail?: string;
  orderId?: number | null;
  dueAt?: string;
  createdBy?: string;
  createdById?: string;
  createdByRole?: string;
}) {
  const title = String(input.title ?? "").trim();
  if (!title || !input.userId) {
    throw createAppError("Task title and assignee are required.", 422);
  }
  const task = await prisma.employeeTask.create({
    data: {
      userId: input.userId,
      title,
      detail: input.detail?.trim() || null,
      orderId: input.orderId ?? null,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      createdBy: input.createdBy?.trim() || null,
    },
  });
  return task;
}

export async function updateTaskStatus(
  id: number,
  status: string,
  actor?: { id: string; role: string },
) {
  if (!["todo", "in_progress", "done", "cancelled"].includes(status)) {
    throw createAppError("Invalid task status.", 422);
  }

  const existing = await prisma.employeeTask.findUnique({ where: { id } });
  if (!existing) {
    throw createAppError("Task not found.", 404);
  }

  if (actor && actor.role !== "admin" && existing.userId !== actor.id) {
    throw createAppError("You can only update your own tasks.", 403);
  }

  const task = await prisma.employeeTask.update({
    where: { id },
    data: { status },
  });
  return task;
}

export async function getAssignableEmployees() {
  const storeId = await getCurrentStoreId();
  const [employees, rows] = await Promise.all([
    prisma.user.findMany({
      where: { role: "employee" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.userStore.findMany({ select: { userId: true, storeId: true } }),
  ]);

  const byUser = new Map<string, Set<number>>();
  for (const row of rows) {
    const set = byUser.get(row.userId) ?? new Set<number>();
    set.add(row.storeId);
    byUser.set(row.userId, set);
  }

return employees.map((employee) => {
    const stores = byUser.get(employee.id);
    const permitted = Boolean(storeId && stores && stores.has(storeId));
    return { id: employee.id, name: employee.name, permitted };
  });
}

