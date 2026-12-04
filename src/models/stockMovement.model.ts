export interface StockMovementRecord {
  id: number;
  product_id: number;
  variation_id: number | null;
  product_name: string;
  direction: "in" | "out" | "return_restock";
  quantity: number;
  reference_order_id: number | null;
  note: string | null;
  created_at: string;
}

export const STOCK_MOVEMENT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL,
  variation_id INTEGER,
  product_name VARCHAR(255) NOT NULL,
  direction VARCHAR(20) NOT NULL CHECK (direction IN ('in', 'out', 'return_restock')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reference_order_id INTEGER,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;
