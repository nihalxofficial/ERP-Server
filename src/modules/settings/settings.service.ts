import {
  getCurrencyDisplay,
  getStoreTimeZone,
  isSteadfastAutoBookEnabled,
} from "../../config/env";
import type { SettingRecord } from "../../models";

export async function getSettings(): Promise<{
  settings: Record<string, string>;
  dbConnected: boolean;
}> {
  const { currency, currencySymbol } = getCurrencyDisplay();
  const defaults: Record<string, string> = {
    currency,
    currencySymbol,
    timeZone: getStoreTimeZone(),
    steadfastAutoBook: String(isSteadfastAutoBookEnabled()),
  };

  // TODO (PostgreSQL): Query `SELECT key, value FROM erp_settings` and merge with defaults
  return { settings: defaults, dbConnected: false };
}

export async function updateSettings(
  settings: Record<string, string>,
): Promise<{ updated: SettingRecord[]; dbConnected: boolean }> {
  const now = new Date().toISOString();
  // TODO (PostgreSQL): Upsert rows into `erp_settings (key, value, updated_at)`
  const updated: SettingRecord[] = Object.entries(settings).map(
    ([key, value]) => ({
      key,
      value,
      updated_at: now,
    }),
  );
  return { updated, dbConnected: false };
}
