import "dotenv/config";
import { defineConfig, env } from "prisma/config";

const provider = (process.env.DB_PROVIDER ?? "postgresql").toLowerCase();

export default defineConfig({
  schema:
    provider === "mysql"
      ? "prisma/schema.mysql.prisma"
      : "prisma/schema.postgres.prisma",
  datasource: {
    url: env("DATABASE_URL"),
  },
});
