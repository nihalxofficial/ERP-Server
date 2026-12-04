import type { StockMovementRecord } from "../../models";

export async function listStockMovements(): Promise<{
  items: StockMovementRecord[];
  dbConnected: boolean;
}> {
  // TODO (PostgreSQL): Query `SELECT * FROM stock_movements ORDER BY created_at DESC LIMIT 100`
  return { items: [], dbConnected: false };
}

export async function recordStockMovement(input: {
  productId: number;
  variationId?: number;
  productName: string;
  direction: StockMovementRecord["direction"];
  quantity: number;
  referenceOrderId?: number;
  note?: string;
}): Promise<{ item: StockMovementRecord; dbConnected: boolean }> {
  // TODO (PostgreSQL): Insert into `stock_movements` table and return created row
  const item: StockMovementRecord = {
    id: 0,
    product_id: input.productId,
    variation_id: input.variationId ?? null,
    product_name: input.productName,
    direction: input.direction,
    quantity: input.quantity,
    reference_order_id: input.referenceOrderId ?? null,
    note: input.note ?? null,
    created_at: new Date().toISOString(),
  };
  return { item, dbConnected: false };
}
