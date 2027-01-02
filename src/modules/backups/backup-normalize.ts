import { normalizeSize } from "../../utils/size-resolver";

function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? (value as Array<Record<string, unknown>>)
    : [];
}

function withDefaultSize(value: unknown): Array<Record<string, unknown>> {
  return asRows(value).map((row) => ({
    ...row,
    size:
      typeof row.size === "string" ? normalizeSize(row.size) : "",
  }));
}

export interface NormalizedStockBackupTables {
  erpProductMeta: Array<Record<string, unknown>>;
  orderStockLines: Array<Record<string, unknown>>;
  stockLogs: Array<Record<string, unknown>>;
  lowStockAlerts: Array<Record<string, unknown>>;
  scanEventItems: Array<Record<string, unknown>>;
  warnings: string[];
}

export function normalizeStockBackupTables(
  rawTables: Record<string, unknown>,
): NormalizedStockBackupTables {
  const warnings: string[] = [];

  const rawMeta = Array.isArray(rawTables.erpProductMeta)
    ? rawTables.erpProductMeta
    : Array.isArray(rawTables.productCosts)
      ? rawTables.productCosts
      : [];

  const hasOrderStockLines = Array.isArray(rawTables.orderStockLines);
  if (!hasOrderStockLines) {
    warnings.push(
      "Backup did not contain OrderStockLine data; restored as empty. Please run the go-live script again.",
    );
  }

  return {
    erpProductMeta: withDefaultSize(rawMeta),
    orderStockLines: hasOrderStockLines
      ? asRows(rawTables.orderStockLines).map((row) => ({
          ...row,
          storeId: Number(row.storeId ?? 0) || 0,
          size: typeof row.size === "string" ? normalizeSize(row.size) : "",
          outQty: Number(row.outQty ?? 0) || 0,
          returnedQty: Number(row.returnedQty ?? 0) || 0,
          needsReview: Boolean(row.needsReview),
        }))
      : [],
    stockLogs: withDefaultSize(rawTables.stockLogs),
    lowStockAlerts: withDefaultSize(rawTables.lowStockAlerts),
    scanEventItems: withDefaultSize(rawTables.scanEventItems),
    warnings,
  };
}
