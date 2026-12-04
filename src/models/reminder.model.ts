export interface ReminderRecord {
  id: number;
  consignment_id: string | null;
  order_id: number | null;
  customer_name: string;
  phone: string | null;
  message: string;
  remind_at: string;
  status: "pending" | "done" | "dismissed";
  created_at: string;
}

export const REMINDER_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS courier_reminders (
  id SERIAL PRIMARY KEY,
  consignment_id VARCHAR(64),
  order_id INTEGER,
  customer_name VARCHAR(180) NOT NULL,
  phone VARCHAR(40),
  message TEXT NOT NULL,
  remind_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
