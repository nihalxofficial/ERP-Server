import { prisma } from "../../prisma";

export const PERMISSIONS = [
  { key: "viewDashboard", label: "View Dashboard" },
  { key: "viewOrders", label: "View Orders" },
  { key: "addOrder", label: "Add Order" },
  { key: "editOrder", label: "Edit Order" },
  { key: "deleteOrder", label: "Delete Order" },
  { key: "bulkOrders", label: "Bulk Orders" },
  { key: "viewProducts", label: "View Products" },
  { key: "addProduct", label: "Add Product" },
  { key: "editProduct", label: "Edit Product" },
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
  { key: "trackParcel", label: "Track Parcel" },
  { key: "manageReturns", label: "Manage Returns" },
  { key: "managePickups", label: "Manage Pickups" },
  { key: "manageReminders", label: "Manage Reminders" },
  { key: "scanReceive", label: "Barcode Receive" },
  { key: "viewAccounts", label: "View Accounts" },
  { key: "addExpense", label: "Add Expense" },
  { key: "editExpense", label: "Edit Expense" },
  { key: "deleteExpense", label: "Delete Expense" },
  { key: "viewReports", label: "View Reports" },
  { key: "manageEmployees", label: "Manage Employees" },
  { key: "manageSettings", label: "Manage Settings" },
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
  }

  return values;
}

async function ensureDefaults() {
  for (const role of ["admin", "employee", "user"]) {
    await prisma.rolePermission.upsert({
      where: { role },
      update: {},
      create: { role, ...defaults(role) },
    });
  }
}

function toValues(row: Record<string, unknown>) {
  return Object.fromEntries(KEYS.map((key) => [key, Boolean(row[key])]));
}

export async function getRolePermissions(
  role: string,
): Promise<Record<string, boolean>> {
  const row = await prisma.rolePermission.upsert({
    where: { role },
    update: {},
    create: { role, ...defaults(role) },
  });
  return toValues(row as unknown as Record<string, unknown>);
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

  return {
    role: row.role,
    values: toValues(row as unknown as Record<string, unknown>),
  };
}