import { defineConfig } from "prisma/config";

try {
  // Prisma CLI does not read Next.js' .env.local automatically. Node's native
  // loader preserves already-exported variables, so CI/shell overrides win.
  process.loadEnvFile(".env.local");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const isPostgres = process.env.DATABASE_KIND === "postgresql";
const configuredSqliteUrl = process.env.DATABASE_URL ?? "file:./prisma/dev.db";
const relativeSqlitePath = configuredSqliteUrl.slice("file:./".length).replaceAll("\\", "/");
const sqliteUrl = configuredSqliteUrl.startsWith("file:./")
  ? `file:${process.cwd().replaceAll("\\", "/")}/${relativeSqlitePath}`
  : configuredSqliteUrl;

export default defineConfig({
  schema: isPostgres
    ? "prisma/postgresql/schema.prisma"
    : "prisma/sqlite/schema.prisma",
  datasource: {
    url: isPostgres
      ? (process.env.POSTGRES_URL ?? process.env.DATABASE_URL ?? "")
      : sqliteUrl,
  },
  migrations: {
    seed: "tsx scripts/seed-demo.ts",
  },
});
