import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { listWooStores } from "../stores/stores.service";

// Canonical per-user permission keys (Phase 1 foundation).
export const PERMISSIONS = [
  {
    key: "orders.view",
    label: "View Orders",
    description: "Orders and customers lists, details, notes, timeline and assignments.",
  },
  {
    key: "orders.edit",
    label: "Edit Orders",
    description: "Edit order details/customer note, status, bulk update, notes and assignments. Orders cannot be deleted.",
  },
  {
    key: "courier.view",
    label: "View Courier",
    description: "Courier bookings, tracking, return requests and reminders.",
  },
  {
    key: "courier.book",
    label: "Create Booking",
    description: "One booking permission: Courier -> Add Booking, Orders -> Book Selected, and order-edit booking.",
  },
  {
    key: "courier.resend",
    label: "Resend Parcel",
    description: "Order Edit & Resend creates a new consignment.",
  },
  {
    key: "courier.scan",
    label: "Scan & Restock",
    description: "Barcode scan for received/returned parcels; restocks exact product quantities automatically.",
  },
  {
    key: "courier.pickup",
    label: "Pickup Request",
    description: "Create SteadFast pickup requests.",
  },
  {
    key: "products.view",
    label: "View Products",
    description: "Products, categories, stock views, low/out-of-stock and product history.",
  },
  {
    key: "products.edit",
    label: "Edit Products",
    description: "Add/edit/delete products, variations and categories, return restock and product cost.",
  },
  {
    key: "products.stock",
    label: "Manage Stock",
    description: "Manual stock in/out and ERP stock quantities (does not touch WooCommerce stock).",
  },
  {
    key: "accounts.view",
    label: "View Accounts",
    description: "Accounts overview, revenue, profit, settlements and expenses.",
  },
  {
    key: "accounts.edit",
    label: "Edit Accounts",
    description: "Add/delete expenses.",
  },
  {
    key: "stores.manage",
    label: "Manage Stores",
    description: "Settings -> Stores credentials and connection tests (admin role required).",
  },
  {
    key: "backup.manage",
    label: "Manage Backups",
    description: "Create/download/restore backups and schedule (admin role required).",
  },
  {
    key: "reports.view",
    label: "View Reports",
    description: "Reports page, performance tables and CSV export.",
  },
  {
    key: "notifications.view",
    label: "View Notifications",
    description: "Notification bell, unread count and mark read.",
  },
] as const;

export type PermissionKey = string;

const NEW_KEYS: string[] = PERMISSIONS.map((permission) => permission.key);

// Legacy route/page keys still used across the app, mapped onto the new keys.
const LEGACY_MAP: Record<string, string> = {
  viewOrders: "orders.view",
  manageOrder: "orders.edit",
  bulkManage: "orders.edit",
  bulkDelete: "orders.edit",
  viewProducts: "products.view",
  manageProduct: "products.edit",
  deleteProduct: "products.edit",
  adjustStock: "products.stock",
  manageVariations: "products.edit",
  deleteVariation: "products.edit",
  manageCategories: "products.edit",
  deleteCategory: "products.edit",
  viewCustomers: "orders.view",
  viewCourier: "courier.view",
  bookParcel: "courier.book",
  resendParcel: "courier.resend",
  trackParcel: "courier.view",
  manageReturns: "courier.view",
  managePickups: "courier.pickup",
  manageReminders: "courier.view",
  scanReceive: "courier.scan",
  returnStock: "courier.scan",
  viewAccounts: "accounts.view",
  manageExpense: "accounts.edit",
  deleteExpense: "accounts.edit",
  viewReports: "reports.view",
  manageEmployees: "employees.manage",
  managePermissions: "settings.view",
  viewActivity: "settings.view",
  manageBackup: "backup.manage",
  manageStore: "stores.manage",
};

// New key -> legacy keys it replaces (used to derive defaults from old roles).
const NEW_TO_LEGACY: Record<string, string[]> = {
  "orders.view": ["viewOrders"],
  "orders.edit": ["manageOrder", "bulkManage", "bulkDelete"],
  "courier.view": [
    "viewCourier",
    "trackParcel",
    "manageReturns",
    "manageReminders",
  ],
  "courier.book": ["bookParcel"],
  "courier.resend": ["resendParcel"],
  "courier.scan": ["scanReceive", "returnStock"],
  "courier.pickup": ["managePickups"],
  "products.view": ["viewProducts"],
  "products.edit": [
    "manageProduct",
    "deleteProduct",
    "manageVariations",
    "deleteVariation",
    "manageCategories",
    "deleteCategory",
  ],
  "products.stock": ["adjustStock"],
  "accounts.view": ["viewAccounts"],
  "accounts.edit": ["manageExpense", "deleteExpense"],
  "stores.manage": ["manageStore"],
  "backup.manage": ["manageBackup"],
  "reports.view": ["viewReports"],
  "notifications.view": ["viewOrders"],
};

export function resolvePermissionKey(key: string): string {
  if (NEW_KEYS.includes(key)) return key;
  return LEGACY_MAP[key] ?? key;
}

function emptyValues(): Record<string, boolean> {
  return Object.fromEntries(NEW_KEYS.map((key) => [key, false]));
}

function allTrueValues(): Record<string, boolean> {
  return Object.fromEntries(NEW_KEYS.map((key) => [key, true]));
}

async function deriveValuesFromRole(role: string): Promise<Record<string, boolean>> {
  if (role === "admin") {
    return allTrueValues();
  }

  const values = emptyValues();
  const row = await prisma.rolePermission
    .findUnique({ where: { role } })
    .catch(() => null);
  if (!row) return values;

  const legacy = row as unknown as Record<string, boolean>;
  for (const newKey of NEW_KEYS) {
    const sources = NEW_TO_LEGACY[newKey] ?? [];
    values[newKey] = sources.some((source) => Boolean(legacy[source]));
  }
  return values;
}

const cache = new Map<string, { expires: number; values: Record<string, boolean> }>();

function invalidate(userId: string) {
  cache.delete(userId);
}

function toValues(rows: { permission: string; allowed: boolean }[]) {
  const values = emptyValues();
  for (const row of rows) {
    if (row.permission in values) values[row.permission] = row.allowed;
  }
  return values;
}

async function seedUser(userId: string, role: string) {
  const values = await deriveValuesFromRole(role);
  await prisma.userPermission.createMany({
    data: NEW_KEYS.map((key) => ({
      userId,
      permission: key,
      allowed: values[key],
    })),
    skipDuplicates: true,
  });
  return values;
}

// Per-user permissions with a lazy migration from the legacy role table.
export async function getUserPermissions(
  userId: string,
  role = "employee",
): Promise<Record<string, boolean>> {
  // Admins are always fully authorized. Permission rows only tune employees.
  if (role === "admin") {
    return allTrueValues();
  }

  const cached = cache.get(userId);
  if (cached && cached.expires > Date.now()) return cached.values;

  let rows = await prisma.userPermission.findMany({
    where: { userId },
    select: { permission: true, allowed: true },
  });

  // New permission keys are backfilled from the role/legacy defaults without
  // overwriting anything an admin already saved.
  const missing = NEW_KEYS.filter(
    (key) => !rows.some((row) => row.permission === key),
  );
  if (rows.length > 0 && missing.length > 0) {
    const defaults = await deriveValuesFromRole(role);
    await prisma.userPermission.createMany({
      data: missing.map((key) => ({
        userId,
        permission: key,
        allowed: Boolean(defaults[key]),
      })),
      skipDuplicates: true,
    });
    rows = await prisma.userPermission.findMany({
      where: { userId },
      select: { permission: true, allowed: true },
    });
  }

  let values: Record<string, boolean>;
  if (rows.length === 0) {
    values = await seedUser(userId, role);
    rows = await prisma.userPermission.findMany({
      where: { userId },
      select: { permission: true, allowed: true },
    });
    values = toValues(rows);
  } else {
    values = toValues(rows);
  }

  cache.set(userId, { expires: Date.now() + 30_000, values });
  return values;
}

export async function seedAllUsers() {
  const users = await prisma.user.findMany({ select: { id: true, role: true } });
  for (const user of users) {
    const rows = await prisma.userPermission.findMany({
      where: { userId: user.id },
      select: { permission: true },
    });
    if (rows.length === 0) {
      await seedUser(user.id, user.role);
      invalidate(user.id);
      continue;
    }

    const missing = NEW_KEYS.filter(
      (key) => !rows.some((row) => row.permission === key),
    );
    if (missing.length > 0) {
      const defaults = await deriveValuesFromRole(user.role);
      await prisma.userPermission.createMany({
        data: missing.map((key) => ({
          userId: user.id,
          permission: key,
          allowed: Boolean(defaults[key]),
        })),
        skipDuplicates: true,
      });
      invalidate(user.id);
    }
  }
}

export async function listUsersPermissions() {
  await seedAllUsers();

  // Drop rows for permission keys that no longer exist.
  await prisma.userPermission
    .deleteMany({ where: { permission: { notIn: NEW_KEYS } } })
    .catch(() => undefined);

  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      status: true,
      lastLoginAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const rows = await prisma.userPermission.findMany({
    select: { userId: true, permission: true, allowed: true },
  });

  const byUser = new Map<string, { permission: string; allowed: boolean }[]>();
  for (const row of rows) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }

  const [wooStores, userStoreRows] = await Promise.all([
    listWooStores(),
    prisma.userStore.findMany({ select: { userId: true, storeId: true } }),
  ]);

  const storeIdsByUser = new Map<string, number[]>();
  for (const row of userStoreRows) {
    const list = storeIdsByUser.get(row.userId) ?? [];
    list.push(row.storeId);
    storeIdsByUser.set(row.userId, list);
  }

  return {
    permissions: PERMISSIONS,
    stores: wooStores.map((store) => ({ id: store.id, name: store.name })),
    users: users.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
      values: user.role === "admin" ? allTrueValues() : toValues(byUser.get(user.id) ?? []),
      storeIds: storeIdsByUser.get(user.id) ?? [],
    })),
  };
}

export async function updateUserPermissions(
  userId: string,
  values: Record<string, boolean>,
  storeIds?: number[],
  actor?: { id?: string; name?: string },
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw createAppError("User not found.", 404);

  const isAdmin = user.role === "admin";
  // Admin access is immutable: a request cannot revoke any admin permission.
  const changed = isAdmin
    ? []
    : NEW_KEYS.filter((key) => typeof values[key] === "boolean");

  if (changed.length > 0) {
    await prisma.$transaction(
      changed.map((key) =>
        prisma.userPermission.upsert({
          where: { userId_permission: { userId, permission: key } },
          update: { allowed: values[key] },
          create: { userId, permission: key, allowed: values[key] },
        }),
      ),
    );
  }

  if (Array.isArray(storeIds)) {
    const valid = await prisma.store.findMany({
      where: { id: { in: storeIds.map((id) => Number(id)).filter(Number.isInteger) } },
      select: { id: true },
    });
    const ids = valid.map((store) => store.id);

    await prisma.$transaction([
      prisma.userStore.deleteMany({ where: { userId } }),
      ...(ids.length > 0
        ? [
            prisma.userStore.createMany({
              data: ids.map((storeId) => ({ userId, storeId })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  invalidate(userId);

  await prisma.activityLog.create({
    data: {
      actor: actor?.name ?? "Admin",
      actorId: actor?.id ?? null,
      action: "User permissions updated",
      entity: "setting",
      entityId: userId,
      meta: { userId, changed, ...(Array.isArray(storeIds) ? { storeIds } : {}) },
    },
  });

  const [rows, storeRows] = await Promise.all([
    prisma.userPermission.findMany({
      where: { userId },
      select: { permission: true, allowed: true },
    }),
    prisma.userStore.findMany({
      where: { userId },
      select: { storeId: true },
    }),
  ]);
  return {
    userId,
    values: isAdmin ? allTrueValues() : toValues(rows),
    storeIds: storeRows.map((row) => row.storeId),
  };
}
