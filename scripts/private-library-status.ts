import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { privateLibraryIdentitySuggestionsSchema } from "../src/lib/catalog/private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import {
  musicBrainzSearchCacheSchema,
  privateLibraryMusicBrainzEvidenceSchema,
} from "../src/lib/catalog/private-library-musicbrainz-evidence";
import { privateLibrarySeparationCheckpointSchema } from "../src/lib/catalog/private-library-separation";
import { reviewedYouTubeCorpusFileSchema } from "../src/lib/catalog/youtube-corpus";
import { database, disconnectDatabaseForTests } from "../src/lib/server/db-core";
import {
  privateLibraryYouTubeEvidenceSchema,
  standardGoogleApiKeyPattern,
} from "../src/lib/server/private-library-youtube-evidence";

const paths = {
  inventory: path.resolve("var/private-library/inventory.v1.json"),
  youtube: path.resolve("var/private-library/youtube.v1.json"),
  suggestions: path.resolve("var/private-library/identity-suggestions.v1.json"),
  musicBrainzCache: path.resolve("var/private-library/musicbrainz-search-cache.v1.json"),
  releaseEvidence: path.resolve("var/private-library/release-evidence.v1.json"),
  reviewed: path.resolve("var/private-library/reviewed.v1.json"),
  checkpoints: path.resolve("var/media/private/checkpoints"),
};

async function optionalBytes(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function checkpointJsonFiles(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await checkpointJsonFiles(entryPath));
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".json") files.push(entryPath);
  }
  return files;
}

export async function privateLibraryStatus() {
  const [
    inventoryBytes,
    youtubeBytes,
    suggestionBytes,
    musicBrainzCacheBytes,
    releaseEvidenceBytes,
    reviewedBytes,
    checkpointFiles,
  ] = await Promise.all([
    optionalBytes(paths.inventory),
    optionalBytes(paths.youtube),
    optionalBytes(paths.suggestions),
    optionalBytes(paths.musicBrainzCache),
    optionalBytes(paths.releaseEvidence),
    optionalBytes(paths.reviewed),
    checkpointJsonFiles(paths.checkpoints),
  ]);
  const inventory = inventoryBytes
    ? privateLibraryInventorySchema.parse(JSON.parse(inventoryBytes.toString("utf8")) as unknown)
    : null;
  const inventorySha256 = inventoryBytes
    ? createHash("sha256").update(inventoryBytes).digest("hex")
    : null;
  const youtube = youtubeBytes
    ? privateLibraryYouTubeEvidenceSchema.parse(JSON.parse(youtubeBytes.toString("utf8")) as unknown)
    : null;
  const youtubeSha256 = youtubeBytes
    ? createHash("sha256").update(youtubeBytes).digest("hex")
    : null;
  const suggestions = suggestionBytes
    ? privateLibraryIdentitySuggestionsSchema.parse(JSON.parse(suggestionBytes.toString("utf8")) as unknown)
    : null;
  const suggestionsSha256 = suggestionBytes
    ? createHash("sha256").update(suggestionBytes).digest("hex")
    : null;
  const releaseEvidence = releaseEvidenceBytes
    ? privateLibraryMusicBrainzEvidenceSchema.parse(
        JSON.parse(releaseEvidenceBytes.toString("utf8")) as unknown,
      )
    : null;
  const musicBrainzCache = musicBrainzCacheBytes
    ? musicBrainzSearchCacheSchema.parse(
        JSON.parse(musicBrainzCacheBytes.toString("utf8")) as unknown,
      )
    : null;
  const reviewed = reviewedBytes
    ? reviewedYouTubeCorpusFileSchema.parse(JSON.parse(reviewedBytes.toString("utf8")) as unknown)
    : null;
  let validCheckpoints = 0;
  const checkpointVideoIds = new Set<string>();
  for (const filePath of checkpointFiles) {
    const parsed = privateLibrarySeparationCheckpointSchema.safeParse(
      JSON.parse((await readFile(filePath)).toString("utf8")) as unknown,
    );
    if (!parsed.success) continue;
    validCheckpoints += 1;
    checkpointVideoIds.add(parsed.data.youtubeVideoId);
  }
  let databaseCounts = { privateSongs: 0, privateArrangements: 0, privatePackItems: 0 };
  if (process.env.DATABASE_KIND === "sqlite") {
    const db = await database();
    const [privateSongs, privateArrangements, privatePackItems] = await Promise.all([
      db.song.count({ where: { rights: { is: { status: "INTERNAL_TESTING" } } } }),
      db.arrangement.count({ where: { status: "PRIVATE" } }),
      db.packItem.count({ where: { pack: { slug: "private-library", published: true } } }),
    ]);
    databaseCounts = { privateSongs, privateArrangements, privatePackItems };
  }
  const key = process.env.YOUTUBE_API_KEY?.trim() ?? "";
  return {
    schemaVersion: 1,
    youtubeApiKey: key.length === 0
      ? "MISSING"
      : standardGoogleApiKeyPattern.test(key) ? "STANDARD_SHAPE" : "INVALID_SHAPE",
    inventory: {
      files: inventory?.entries.length ?? 0,
      sha256: inventorySha256,
    },
    youtubeEvidence: {
      boundToInventory: Boolean(youtube && inventorySha256 && youtube.inventorySha256 === inventorySha256),
      available: youtube?.entries.filter((entry) => entry.youtube !== null).length ?? 0,
      missing: youtube?.missingVideoIds.length ?? 0,
      generatedAt: youtube?.generatedAt ?? null,
    },
    identitySuggestions: suggestions?.summary ?? null,
    musicBrainzCache: {
      queries: musicBrainzCache?.entries.length ?? 0,
    },
    releaseEvidence: {
      boundToInputs: Boolean(
        releaseEvidence
        && inventorySha256
        && youtubeSha256
        && suggestionsSha256
        && releaseEvidence.inventorySha256 === inventorySha256
        && releaseEvidence.youtubeEvidenceSha256 === youtubeSha256
        && releaseEvidence.identitySuggestionsSha256 === suggestionsSha256
      ),
      matched: releaseEvidence?.summary.matched ?? 0,
      ambiguous: releaseEvidence?.summary.ambiguous ?? 0,
      incomplete: releaseEvidence?.summary.incomplete ?? 0,
      unresolved: releaseEvidence?.summary.unresolved ?? 0,
      generatedAt: releaseEvidence?.generatedAt ?? null,
    },
    reviewed: {
      approved: reviewed?.records.filter((record) => record.decision === "APPROVED").length ?? 0,
      rejected: reviewed?.records.filter((record) => record.decision === "REJECTED").length ?? 0,
    },
    separation: {
      checkpointFiles: validCheckpoints,
      uniqueTracks: checkpointVideoIds.size,
    },
    database: databaseCounts,
    privateLibraryMode: process.env.PRIVATE_LIBRARY_MODE === "true",
  };
}

export async function privateLibraryStatusFromCli(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const json = args.includes("--json");
  if (args.some((argument) => argument !== "--json" && argument !== "--help" && argument !== "-h")) {
    throw new Error("Usage: pnpm library:status [--json]");
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write("Usage: pnpm library:status [--json]\n");
    return;
  }
  const status = await privateLibraryStatus();
  if (json) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    return;
  }
  process.stdout.write(`Private library\n`);
  process.stdout.write(`  Source recordings: ${status.inventory.files}\n`);
  process.stdout.write(`  YouTube key: ${status.youtubeApiKey}\n`);
  process.stdout.write(`  YouTube evidence: ${status.youtubeEvidence.available}/${status.inventory.files}\n`);
  process.stdout.write(`  MusicBrainz cached queries: ${status.musicBrainzCache.queries}\n`);
  process.stdout.write(
    `  MusicBrainz release evidence: ${status.releaseEvidence.matched}/${status.inventory.files} `
      + `(${status.releaseEvidence.boundToInputs ? "current" : "missing or stale"})\n`,
  );
  process.stdout.write(`  Exact reviews: ${status.reviewed.approved}\n`);
  process.stdout.write(
    `  Checkpoint receipts (progress only): ${status.separation.uniqueTracks}/${status.inventory.files}\n`,
  );
  process.stdout.write(`  Playable DB pack items: ${status.database.privatePackItems}\n`);
  process.stdout.write(`  Private mode: ${status.privateLibraryMode ? "enabled" : "disabled"}\n`);
  process.stdout.write(
    "  Verified readiness: run pnpm content:check (full source/WAV hashes and database binding).\n",
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;
if (invokedPath === import.meta.url) {
  privateLibraryStatusFromCli()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    })
    .finally(async () => disconnectDatabaseForTests());
}
