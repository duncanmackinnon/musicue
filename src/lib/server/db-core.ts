import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient as SqlitePrismaClient } from "@/lib/server/generated/sqlite/client";
import { databaseKind, sqliteDatabaseUrl } from "@/lib/server/env";

export type DatabaseClient = SqlitePrismaClient;

const globalDatabase = globalThis as typeof globalThis & {
  musicueDatabase?: DatabaseClient;
};

async function createDatabaseClient(): Promise<DatabaseClient> {
  if (databaseKind() === "postgresql") {
    const [{ PrismaPg }, { PrismaClient: PostgresPrismaClient }] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@/lib/server/generated/postgresql/client"),
    ]);
    const connectionString = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error("POSTGRES_URL is required for PostgreSQL");
    return new PostgresPrismaClient({ adapter: new PrismaPg(connectionString) }) as unknown as DatabaseClient;
  }

  return new SqlitePrismaClient({
    adapter: new PrismaBetterSqlite3({ url: sqliteDatabaseUrl() }),
  });
}

export async function database(): Promise<DatabaseClient> {
  if (!globalDatabase.musicueDatabase) {
    globalDatabase.musicueDatabase = await createDatabaseClient();
  }
  return globalDatabase.musicueDatabase;
}

export async function disconnectDatabaseForTests(): Promise<void> {
  if (globalDatabase.musicueDatabase) {
    await globalDatabase.musicueDatabase.$disconnect();
    delete globalDatabase.musicueDatabase;
  }
}
