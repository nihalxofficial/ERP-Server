import type { ExpenseRecord } from "../../models";

export async function listExpenses(): Promise<{
  items: ExpenseRecord[];
  totalAmount: number;
  dbConnected: boolean;
}> {
  // TODO (PostgreSQL): Query `SELECT * FROM expenses ORDER BY incurred_at DESC, id DESC`
  return { items: [], totalAmount: 0, dbConnected: false };
}

export async function createExpense(input: {
  title: string;
  category: ExpenseRecord["category"];
  amount: number;
  note?: string;
  incurredAt?: string;
}): Promise<{ item: ExpenseRecord; dbConnected: boolean }> {
  // TODO (PostgreSQL): Insert into `expenses` table and return the created row via RETURNING *
  const item: ExpenseRecord = {
    id: 0,
    title: input.title,
    category: input.category,
    amount: input.amount,
    note: input.note ?? null,
    incurred_at: input.incurredAt ?? new Date().toISOString().slice(0, 10),
    created_at: new Date().toISOString(),
  };
  return { item, dbConnected: false };
}

export async function deleteExpense(id: number): Promise<{
  deleted: boolean;
  id: number;
  dbConnected: boolean;
}> {
  // TODO (PostgreSQL): Execute `DELETE FROM expenses WHERE id = $1`
  return { deleted: false, id, dbConnected: false };
}
