import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { discoveredYouTubeCorpusSnapshotSchema } from "../src/lib/catalog/youtube-corpus";
import { database, disconnectDatabaseForTests } from "../src/lib/server/db-core";
import { importYouTubeCorpusSnapshot } from "./lib/youtube-corpus-import";

const argumentsList = process.argv.slice(2);
const valueAfter = (name: string) => {
  const index = argumentsList.indexOf(name);
  return index >= 0 ? argumentsList[index + 1] : undefined;
};

export async function importYouTubeCorpusFromCli(): Promise<void> {
  if (argumentsList.includes("--help")) {
    process.stdout.write(`Usage: pnpm corpus:import [options]

Options:
  --input <path>   Snapshot path (default var/corpus/youtube/discovered.v1.json)
  --help           Show this help

This imports raw evidence into YouTubeCorpusCandidate only. It never creates a
playable song or exposes an unreviewed title as an answer.
`);
    return;
  }
  const inputPath = path.resolve(valueAfter("--input") ?? "var/corpus/youtube/discovered.v1.json");
  const source = await readFile(inputPath, "utf8");
  const snapshot = discoveredYouTubeCorpusSnapshotSchema.parse(JSON.parse(source) as unknown);
  const db = await database();
  const result = await importYouTubeCorpusSnapshot(db, snapshot);
  process.stdout.write(
    `Imported ${result.imported} verified YouTube candidates; ${result.totalStored} are stored for review.\n`,
  );
  if (result.identityReviewsReset > 0) {
    process.stdout.write(`${result.identityReviewsReset} changed video identities were reset to PENDING.\n`);
  }
  if (result.expiredRemoved > 0) {
    process.stdout.write(`Removed ${result.expiredRemoved} expired YouTube metadata rows.\n`);
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  importYouTubeCorpusFromCli()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabaseForTests();
    });
}
