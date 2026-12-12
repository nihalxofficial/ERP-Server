import type { ExpenseRecord } from "../../models";
import { prisma } from "../../prisma";
import { createAppError } from "../../middlewares/errorHandler";
import { getCurrentStoreId } from "../stores/stores.service";

const DEFAULT_CATEGORIES = [
  "Rent",
  "Salary",
  "Utilities",
  "Internet",
  "Transport",
  "Fuel",
  "Packaging",
  "Marketing",
  "Software",
  "Domain",
  "Hosting",
  "SSL",
  "Email",
  "SMS",
  "SteadFast",
  "Courier",
  "Return",
  "Refund",
  "Bank Charge",
  "Tax",
  "Maintenance",
  "Misc",
];

async function ensureCategories(storeId: number | null) {
  await prisma.expenseCategory.createMany({
    data: DEFAULT_CATEGORIES.map((name) => ({ name, storeId })),
    skipDuplicates: true,
  });
}

export async function listExpenseCategories() {
  const storeId = await getCurrentStoreId();
  await ensureCategories(storeId);
  const rows = await prisma.expenseCategory.findMany({
    where: { storeId },
    orderBy: { name: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function createExpenseCategory(input: {
  name: string;
  createdBy?: string;
}) {
  const storeId = await getCurrentStoreId();
  const name = input.name.trim();
  if (!name) throw createAppError("Category name is required.", 422);
  await ensureCategories(storeId);

  const existing = await prisma.expenseCategory.findFirst({
    where: { storeId, name: { equals: name, mode: "insensitive" } },
  });
  if (existing) {
    return {
      id: existing.id,
      name: existing.name,
      createdBy: existing.createdBy,
      createdAt: existing.createdAt.toISOString(),
    };
  }

  const row = await prisma.expenseCategory.create({
    data: { storeId, name, createdBy: input.createdBy || null },
  });
  return {
    id: row.id,
    name: row.name,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function deleteExpenseCategory(id: number) {
  const storeId = await getCurrentStoreId();
  const row = await prisma.expenseCategory.findFirst({
    where: { id, storeId },
  });
  if (!row) throw createAppError("Category not found.", 404);

  const used = await prisma.expense.count({
    where: { storeId, category: row.name },
  });
  if (used > 0) {
    throw createAppError(
      "This category is used by expenses and cannot be deleted.",
      409,
    );
  }

  await prisma.expenseCategory.delete({ where: { id } });
  return { deleted: true, id };
}

type ExpenseRow = {
  id: number;
  date: Date;
  category: string;
  amount: number;
  paymentMethod: string | null;
  referenceId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
};

function toRecord(row: ExpenseRow): ExpenseRecord {
  return {
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    category: row.category,
    amount: row.amount,
    paymentMethod: row.paymentMethod,
    referenceId: row.referenceId,
    note: row.note,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listExpenses(): Promise<{
  items: ExpenseRecord[];
  totalAmount: number;
  dbConnected: boolean;
}> {
  const storeId = await getCurrentStoreId();
  const rows = await prisma.expense.findMany({
    where: { storeId },
    orderBy: [{ date: "desc" }, { id: "desc" }],
  });

  return {
    items: rows.map(toRecord),
    totalAmount: rows.reduce((sum, row) => sum + row.amount, 0),
    dbConnected: true,
  };
}

export async function createExpense(input: {
  date?: string;
  category: string;
  amount: number;
  paymentMethod?: string;
  referenceId?: string;
  note?: string;
  createdBy?: string;
}): Promise<{ item: ExpenseRecord; dbConnected: boolean }> {
  if (
    input.category.trim().toLowerCase() === "refund" &&
    !input.referenceId?.trim()
  ) {
    throw createAppError("Reference ID is required for refund expenses.", 422);
  }

  const storeId = await getCurrentStoreId();
  const date = input.date ? new Date(input.date) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;

  const row = await prisma.expense.create({
    data: {
      storeId,
      date: safeDate,
      category: input.category,
      amount: input.amount,
      paymentMethod: input.paymentMethod || null,
      referenceId: input.referenceId || null,
      note: input.note || null,
      createdBy: input.createdBy || null,
    },
  });

  return { item: toRecord(row), dbConnected: true };
}

export async function deleteExpense(id: number): Promise<{
  deleted: boolean;
  id: number;
  dbConnected: boolean;
}> {
  const storeId = await getCurrentStoreId();
  const exists = await prisma.expense.findFirst({
    where: { id, storeId },
    select: { id: true },
  });

  if (!exists) {
    return { deleted: false, id, dbConnected: true };
  }

  await prisma.expense.delete({ where: { id } });
  return { deleted: true, id, dbConnected: true };
}
