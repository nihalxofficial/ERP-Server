import { spawnSync } from "node:child_process";

const provider = (process.env.DB_PROVIDER ?? "postgresql").toLowerCase();
const schema =
  provider === "mysql"
    ? "prisma/schema.mysql.prisma"
    : "prisma/schema.postgres.prisma";

const args = process.argv.slice(2);
const result = spawnSync(
  "npx",
  ["prisma", ...args, "--schema", schema],
  { stdio: "inherit", shell: process.platform === "win32" },
);

process.exit(result.status ?? 1);