export interface ExpenseRecord {
  id: number;
  title: string;
  category: "shipping" | "ads" | "packaging" | "salary" | "rent" | "other";
  amount: number;
  note: string | null;
  incurred_at: string;
  created_at: string;
}

export const EXPENSE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'other',
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  note TEXT,
  incurred_at DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
