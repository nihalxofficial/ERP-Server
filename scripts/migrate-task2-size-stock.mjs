import "dotenv/config";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString });
const client = await pool.connect();

try {
  await client.query("BEGIN");

  // 1. Add size column (NOT NULL DEFAULT '') to existing stock tables.
  await client.query(
    `ALTER TABLE "ErpProductMeta" ADD COLUMN IF NOT EXISTS "size" TEXT NOT NULL DEFAULT ''`,
  );
  await client.query(
    `ALTER TABLE "StockLog" ADD COLUMN IF NOT EXISTS "size" TEXT NOT NULL DEFAULT ''`,
  );
  await client.query(
    `ALTER TABLE "LowStockAlert" ADD COLUMN IF NOT EXISTS "size" TEXT NOT NULL DEFAULT ''`,
  );
  await client.query(
    `ALTER TABLE "ScanEventItem" ADD COLUMN IF NOT EXISTS "size" TEXT NOT NULL DEFAULT ''`,
  );

  // 2. Replace ErpProductMeta unique index (storeId, productId) -> (storeId, productId, size).
  await client.query(
    `DROP INDEX IF EXISTS "ErpProductMeta_storeId_productId_key"`,
  );
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS "ErpProductMeta_storeId_productId_size_key" ON "ErpProductMeta"("storeId", "productId", "size")`,
  );
  await client.query(
    `CREATE INDEX IF NOT EXISTS "ErpProductMeta_storeId_productId_idx" ON "ErpProductMeta"("storeId", "productId")`,
  );

  // 3. Create OrderStockLine table.
  await client.query(`
    CREATE TABLE IF NOT EXISTS "OrderStockLine" (
      "id" SERIAL NOT NULL,
      "storeId" INTEGER NOT NULL DEFAULT 0,
      "orderId" INTEGER NOT NULL,
      "lineItemId" INTEGER NOT NULL,
      "productId" INTEGER NOT NULL,
      "size" TEXT NOT NULL DEFAULT '',
      "outQty" INTEGER NOT NULL DEFAULT 0,
      "returnedQty" INTEGER NOT NULL DEFAULT 0,
      "needsReview" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "OrderStockLine_pkey" PRIMARY KEY ("id")
    )
  `);
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS "OrderStockLine_storeId_orderId_lineItemId_key" ON "OrderStockLine"("storeId", "orderId", "lineItemId")`,
  );
  await client.query(
    `CREATE INDEX IF NOT EXISTS "OrderStockLine_storeId_orderId_idx" ON "OrderStockLine"("storeId", "orderId")`,
  );
  await client.query(
    `CREATE INDEX IF NOT EXISTS "OrderStockLine_storeId_productId_size_idx" ON "OrderStockLine"("storeId", "productId", "size")`,
  );

  await client.query("COMMIT");
  console.log("Task 2 schema migration applied safely.");
} catch (error) {
  await client.query("ROLLBACK");
  console.error("Migration failed, rolled back:", error);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
