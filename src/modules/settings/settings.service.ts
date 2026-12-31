import {
  getCurrencyDisplay,
  getStoreTimeZone,
  isSteadfastAutoBookEnabled,
} from "../../config/env";
import { prisma } from "../../prisma";
import type { SettingRecord } from "../../models";

const GENERAL_DEFAULTS: Record<string, string> = {
  appName: "ERP",
  slogan: "Operations Suite",
  slug: "erp",
  logoUrl: "",
  phone: "",
  email: "",
  address: "",
  copyright: "",
  description:
    "Operations dashboard for orders, delivery, inventory and reports.",
};

export async function getSettings(): Promise<{
  settings: Record<string, string>;
  dbConnected: boolean;
}> {
  const { currency, currencySymbol } = getCurrencyDisplay();

  let stored: Record<string, string> = {};
  let dbConnected = true;
  try {
    const rows = await prisma.setting.findMany();
    stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  } catch {
    dbConnected = false;
  }

  return {
    settings: {
      ...GENERAL_DEFAULTS,
      currency,
      currencySymbol,
      timeZone: getStoreTimeZone(),
      steadfastAutoBook: String(isSteadfastAutoBookEnabled()),
      ...stored,
    },
    dbConnected,
  };
}

export async function updateSettings(
  settings: Record<string, string>,
): Promise<{ updated: SettingRecord[]; dbConnected: boolean }> {
  const entries = Object.entries(settings).filter(
    ([, value]) => typeof value === "string",
  );

  if (entries.length > 0) {
    await prisma.$transaction(
      entries.map(([key, value]) =>
        prisma.setting.upsert({
          where: { key },
          update: { value },
          create: { key, value },
        }),
      ),
    );
  }

  const rows = await prisma.setting.findMany();
  return {
    updated: rows.map((row) => ({
      key: row.key,
      value: row.value,
      updated_at: row.updatedAt.toISOString(),
    })),
    dbConnected: true,
  };
}
