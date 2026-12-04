export interface SettingRecord {
  key: string;
  value: string;
  updated_at: string;
}

export const SETTING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS erp_settings (
  key VARCHAR(100) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
