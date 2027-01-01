import "dotenv/config";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString });
try {
  const result = await pool.query(`
    UPDATE "CourierBooking"
    SET "lastStatus" = LOWER(TRIM("lastStatus"))
    WHERE "lastStatus" IS NOT NULL
      AND "lastStatus" <> LOWER(TRIM("lastStatus"))
  `);
  console.log(`Lowercased ${result.rowCount ?? 0} CourierBooking.lastStatus row(s).`);
} finally {
  await pool.end();
}
