import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { privateLibraryIdentitySuggestionsSchema } from "../src/lib/catalog/private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import {
  buildPrivateLibraryMusicBrainzEvidence,
  createMusicBrainzSearchClient,
  emptyMusicBrainzSearchCache,
  MUSICBRAINZ_DEFAULT_SEARCH_LIMIT,
  musicBrainzSearchCacheSchema,
  prefetchPrivateLibraryMusicBrainzEvidence,
  type MusicBrainzSearchCache,
} from "../src/lib/catalog/private-library-musicbrainz-evidence";
import { privateLibraryYouTubeEvidenceSchema } from "../src/lib/server/private-library-youtube-evidence";

const DEFAULT_INVENTORY = "var/private-library/inventory.v1.json";
const DEFAULT_YOUTUBE = "var/private-library/youtube.v1.json";
const DEFAULT_SUGGESTIONS = "var/private-library/identity-suggestions.v1.json";
const DEFAULT_CACHE = "var/private-library/musicbrainz-search-cache.v1.json";
const DEFAULT_OUTPUT = "var/private-library/release-evidence.v1.json";

type Arguments = {
  help: boolean;
  inventoryPath: string;
  youtubePath: string;
  suggestionsPath: string;
  cachePath: string;
  outputPath: string;
  limit: number;
  refresh: boolean;
};

function requiredValue(args: readonly string[], index: number): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${args[index]} requires a value.`);
  return value;
}

export function parseMusicBrainzEvidenceArguments(args: readonly string[]): Arguments {
  const result: Arguments = {
    help: false,
    inventoryPath: DEFAULT_INVENTORY,
    youtubePath: DEFAULT_YOUTUBE,
    suggestionsPath: DEFAULT_SUGGESTIONS,
    cachePath: DEFAULT_CACHE,
    outputPath: DEFAULT_OUTPUT,
    limit: MUSICBRAINZ_DEFAULT_SEARCH_LIMIT,
    refresh: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      result.help = true;
      continue;
    }
    if (argument === "--refresh") {
      result.refresh = true;
      continue;
    }
    if (["--inventory", "--youtube", "--suggestions", "--cache", "--output", "--limit"].includes(argument)) {
      const value = requiredValue(args, index);
      if (argument === "--inventory") result.inventoryPath = value;
      else if (argument === "--youtube") result.youtubePath = value;
      else if (argument === "--suggestions") result.suggestionsPath = value;
      else if (argument === "--cache") result.cachePath = value;
      else if (argument === "--output") result.outputPath = value;
      else result.limit = Number(value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown MusicBrainz evidence option: ${argument}`);
  }
  return result;
}

const sha256 = (bytes: string) => createHash("sha256").update(bytes, "utf8").digest("hex");

async function readCache(filePath: string): Promise<MusicBrainzSearchCache> {
  try {
    return musicBrainzSearchCacheSchema.parse(
      JSON.parse(await readFile(filePath, "utf8")) as unknown,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyMusicBrainzSearchCache();
    throw error;
  }
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeJsonAtomically(
  filePath: string,
  value: unknown,
): Promise<"unchanged" | "written"> {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  try {
    if (await readFile(filePath, "utf8") === serialized) return "unchanged";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  await writeFile(temporaryPath, serialized, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporaryPath, filePath);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const transientWindowsLock = code === "EPERM" || code === "EACCES" || code === "EBUSY";
        if (!transientWindowsLock || attempt >= 7) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, 50 * (2 ** attempt)));
      }
    }
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  return "written";
}

function helpText(): string {
  return `Usage: pnpm library:release-evidence [options]\n\nQueries the official MusicBrainz Web Service at no more than one request per\nsecond. Only exact normalized Apple title-and-artist matches with an original\nfirst-release date can pass. Results are cached after every request.\n\nOptions:\n  --inventory <path>    Inventory JSON (default ${DEFAULT_INVENTORY})\n  --youtube <path>      YouTube evidence JSON (default ${DEFAULT_YOUTUBE})\n  --suggestions <path>  Apple suggestions JSON (default ${DEFAULT_SUGGESTIONS})\n  --cache <path>        Resumable MusicBrainz cache (default ${DEFAULT_CACHE})\n  --output <path>       Release evidence JSON (default ${DEFAULT_OUTPUT})\n  --limit <1-100>       Recording results per exact query (default ${MUSICBRAINZ_DEFAULT_SEARCH_LIMIT})\n  --refresh             Refresh each cached MusicBrainz query once\n  --help                Show this help\n`;
}

export async function hydratePrivateLibraryMusicBrainzFromCli(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parseMusicBrainzEvidenceArguments(args);
  if (parsed.help) {
    process.stdout.write(helpText());
    return;
  }
  const inventoryPath = path.resolve(parsed.inventoryPath);
  const youtubePath = path.resolve(parsed.youtubePath);
  const suggestionsPath = path.resolve(parsed.suggestionsPath);
  const cachePath = path.resolve(parsed.cachePath);
  const outputPath = path.resolve(parsed.outputPath);
  const [inventoryBytes, youtubeBytes, suggestionsBytes, initialCache] = await Promise.all([
    readFile(inventoryPath, "utf8"),
    readOptionalFile(youtubePath),
    readFile(suggestionsPath, "utf8"),
    readCache(cachePath),
  ]);

  const inventory = privateLibraryInventorySchema.parse(JSON.parse(inventoryBytes) as unknown);
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(
    JSON.parse(suggestionsBytes) as unknown,
  );
  const inventorySha256 = sha256(inventoryBytes);
  if (suggestions.inventorySha256 !== inventorySha256) {
    throw new Error("Identity suggestions belong to a different inventory. Run pnpm library:suggest again.");
  }
  const client = createMusicBrainzSearchClient({
    userAgent: process.env.MUSICBRAINZ_USER_AGENT?.trim() || undefined,
  });
  let lastReportedCacheSize = initialCache.entries.length;
  const persistCache = async (updatedCache: MusicBrainzSearchCache): Promise<void> => {
    await writeJsonAtomically(cachePath, updatedCache);
    const size = updatedCache.entries.length;
    if (size === 1 || size - lastReportedCacheSize >= 10) {
      process.stdout.write(`Cached ${size} MusicBrainz search response${size === 1 ? "" : "s"}.\n`);
      lastReportedCacheSize = size;
    }
  };

  if (youtubeBytes === null || suggestions.youtubeEvidenceSha256 === null) {
    if (youtubeBytes === null && suggestions.youtubeEvidenceSha256 !== null) {
      throw new Error(
        "Identity suggestions refer to selected-video evidence that is missing. Run pnpm library:hydrate again.",
      );
    }
    process.stdout.write(
      `Prefetching MusicBrainz for exact filename + Apple identities across ${inventory.entries.length} files.\n`,
    );
    const prefetched = await prefetchPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256,
      suggestions,
      cache: initialCache,
      client,
      queryLimit: parsed.limit,
      refresh: parsed.refresh,
      onCacheChanged: persistCache,
    });
    await writeJsonAtomically(cachePath, prefetched.cache);
    process.stdout.write(
      `MusicBrainz cache ready for ${prefetched.eligibleFiles} filename-exact files `
        + `(${prefetched.liveRequests} live requests, ${prefetched.ambiguousFiles} ambiguous, `
        + `${prefetched.unmatchedFiles} without an exact filename identity).\n`,
    );
    process.stdout.write(
      "No approval evidence was written because current selected-video identity is not bound. "
        + "After YouTube hydration succeeds, rerun library:suggest and this command will reuse the cache.\n",
    );
    return;
  }

  const youtubeEvidence = privateLibraryYouTubeEvidenceSchema.parse(JSON.parse(youtubeBytes) as unknown);
  process.stdout.write(
    `Checking exact original-release evidence for ${inventory.entries.length} files with MusicBrainz.\n`,
  );
  const { evidence, cache } = await buildPrivateLibraryMusicBrainzEvidence({
    inventory,
    inventorySha256,
    youtubeEvidence,
    youtubeEvidenceSha256: sha256(youtubeBytes),
    suggestions,
    identitySuggestionsSha256: sha256(suggestionsBytes),
    cache: initialCache,
    client,
    queryLimit: parsed.limit,
    refresh: parsed.refresh,
    onCacheChanged: persistCache,
  });
  await writeJsonAtomically(cachePath, cache);
  const writeResult = await writeJsonAtomically(outputPath, evidence);
  process.stdout.write(
    `${writeResult === "unchanged" ? "Verified" : "Saved"} MusicBrainz evidence: `
      + `${evidence.summary.matched} matched, ${evidence.summary.ambiguous} ambiguous, `
      + `${evidence.summary.incomplete} missing release details, ${evidence.summary.unresolved} unresolved.\n`,
  );
  process.stdout.write(`Release evidence: ${path.relative(process.cwd(), outputPath)}\n`);
  process.stdout.write("No songs were approved and no audio or database records were changed.\n");
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  hydratePrivateLibraryMusicBrainzFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "MusicBrainz evidence failed."}\n`);
    process.exitCode = 1;
  });
}
