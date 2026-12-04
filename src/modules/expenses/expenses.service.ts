import type { ExpenseRecord } from "../../models";
import { prisma } from "../../prisma";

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
  const rows = await prisma.expense.findMany({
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
  const date = input.date ? new Date(input.date) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;

  const row = await prisma.expense.create({
    data: {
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
  const exists = await prisma.expense.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!exists) {
    return { deleted: false, id, dbConnected: true };
  }

  await prisma.expense.delete({ where: { id } });
  return { deleted: true, id, dbConnected: true };
}