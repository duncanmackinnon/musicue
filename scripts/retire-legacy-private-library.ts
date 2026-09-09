import path from "node:path";
import { pathToFileURL } from "node:url";

import { Temporal } from "@js-temporal/polyfill";

import { productConfig } from "../src/config/product";
import { database, disconnectDatabaseForTests } from "../src/lib/server/db-core";
import { retireLegacyPrivateLibrary } from "./seed-bulk-private-library";

export async function retireLegacyPrivateLibraryFromCli(): Promise<void> {
  if (
    process.env.DATABASE_KIND !== "sqlite"
    || process.env.MEDIA_STORAGE !== "filesystem"
    || process.env.VERCEL !== undefined
    || process.env.NODE_ENV === "production"
  ) {
    throw new Error("Legacy private-library retirement is limited to local SQLite/filesystem mode.");
  }
  const timeZone = process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone;
  const today = Temporal.Now.instant().toZonedDateTimeISO(timeZone).toPlainDate().toString();
  const db = await database();
  const result = await db.$transaction(
    (transaction) => retireLegacyPrivateLibrary(transaction, today),
    { timeout: 30_000 },
  );
  process.stdout.write(
    `Retired ${result.arrangements} legacy arrangement(s), `
      + `${result.dailyPuzzles} current/future daily puzzle(s), and `
      + `${result.packs} legacy pack(s). No rows or media files were deleted.\n`,
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  retireLegacyPrivateLibraryFromCli()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabaseForTests();
    });
}
