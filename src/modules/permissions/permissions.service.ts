import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";

const PERMISSIONS = [
  { key: "viewDashboard", label: "View Dashboard" },
  { key: "viewOrders", label: "View Orders" },
  { key: "manageOrder", label: "Manage Orders" },

  { key: "bulkManage", label: "Bulk Manage" },
  { key: "bulkDelete", label: "Bulk Delete" },
  { key: "viewProducts", label: "View Products" },
  { key: "manageProduct", label: "Manage Products" },
  { key: "deleteProduct", label: "Delete Product" },
  { key: "adjustStock", label: "Adjust Stock" },
  { key: "returnStock", label: "Return Stock" },
  { key: "manageVariations", label: "Manage Variations" },
  { key: "deleteVariation", label: "Delete Variation" },
  { key: "manageCategories", label: "Manage Categories" },
  { key: "deleteCategory", label: "Delete Category" },
  { key: "viewCustomers", label: "View Customers" },
  { key: "viewCourier", label: "View Courier" },
  { key: "bookParcel", label: "Book Parcel" },
  { key: "resendParcel", label: "Resend Parcel" },
  { key: "trackParcel", label: "Track Parcel" },
  { key: "manageReturns", label: "Manage Returns" },
  { key: "managePickups", label: "Manage Pickups" },
  { key: "manageReminders", label: "Manage Reminders" },
  { key: "scanReceive", label: "Barcode Receive" },
  { key: "viewAccounts", label: "View Accounts" },
  { key: "manageExpense", label: "Manage Expenses" },
  { key: "deleteExpense", label: "Delete Expense" },
  { key: "viewReports", label: "View Reports" },
  { key: "manageEmployees", label: "Manage Employees" },
  { key: "managePermissions", label: "Manage Permissions" },
  { key: "viewActivity", label: "View Activity Log" },
  { key: "manageBackup", label: "Manage Backup" },
  { key: "manageStore", label: "Manage Stores" },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]["key"];

const KEYS = PERMISSIONS.map((permission) => permission.key);

function defaults(role: string): Record<string, boolean> {
  const values = Object.fromEntries(KEYS.map((key) => [key, false])) as Record<
    string,
    boolean
  >;

  if (role === "admin") {
    for (const key of KEYS) values[key] = true;
    return values;
  }

  if (role === "user") {
    return values;
  }

  if (role === "employee") {
    for (const key of KEYS) {
      values[key] = !key.startsWith("delete");
    }
    values.managePermissions = false;
    values.manageEmployees = false;
    values.manageBackup = false;
    values.manageStore = false;
  }

  return values;
}

async function ensureDefaults() {
  for (const role of ["admin", "employee", "user"]) {
    await prisma.rolePermission.upsert({
      where: { role },
      update:
        role === "admin" ? { manageStore: true, manageBackup: true } : {},
      create: { role, ...defaults(role) },
    });
  }
}

function toValues(row: Record<string, unknown>) {
  return Object.fromEntries(KEYS.map((key) => [key, Boolean(row[key])]));
}

const permissionCache = new Map<
  string,
  { expires: number; values: Record<string, boolean> }
>();

export async function getRolePermissions(
  role: string,
): Promise<Record<string, boolean>> {
  if (role === "admin") return defaults("admin");

  const cached = permissionCache.get(role);
  if (cached && cached.expires > Date.now()) return cached.values;

  let row = await prisma.rolePermission.findUnique({ where: { role } });
  if (!row) {
    row = await prisma.rolePermission.create({
      data: { role, ...defaults(role) },
    });
  }
  const values = toValues(row as unknown as Record<string, unknown>);
  permissionCache.set(role, { expires: Date.now() + 60_000, values });
  return values;
}

export async function listRolePermissions() {
  await ensureDefaults();

  const rows = await prisma.rolePermission.findMany({
    orderBy: { role: "asc" },
  });

  return {
    permissions: PERMISSIONS,
    roles: rows.map((row) => ({
      role: row.role,
      values: toValues(row as unknown as Record<string, unknown>),
    })),
  };
}

export async function updateRolePermissions(
  role: string,
  values: Record<string, boolean>,
) {
  if (!["admin", "employee", "user"].includes(role)) {
    throw createAppError("Invalid role.", 422);
  }
  if (role === "admin" && values.managePermissions === false) {
    throw createAppError(
      "Admin cannot remove managePermissions from itself.",
      400,
    );
  }

  const data = Object.fromEntries(
    KEYS.filter((key) => typeof values[key] === "boolean").map((key) => [
      key,
      values[key],
    ]),
  );

  const row = await prisma.rolePermission.upsert({
    where: { role },
    update: data,
    create: { role, ...defaults(role), ...data },
  });

  permissionCache.delete(role);
  return {
    role: row.role,
    values: toValues(row as unknown as Record<string, unknown>),
  };
}