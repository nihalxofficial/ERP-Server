export interface ActivityLogRecord {
  id: number;
  domain: "order" | "product" | "courier" | "expense" | "setting";
  action: string;
  entity_id: string | null;
  summary: string;
  created_at: string;
}

export const ACTIVITY_LOG_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS activity_logs (
  id SERIAL PRIMARY KEY,
  domain VARCHAR(40) NOT NULL,
  action VARCHAR(80) NOT NULL,
  entity_id VARCHAR(64),
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
