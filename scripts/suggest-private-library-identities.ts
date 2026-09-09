import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  APPLE_ITUNES_MAXIMUM_LIMIT,
  appleSearchCacheSchema,
  buildPrivateLibraryIdentitySuggestions,
  createAppleItunesSearchClient,
  emptyAppleSearchCache,
  type AppleSearchCache,
} from "../src/lib/catalog/private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import { privateLibraryYouTubeEvidenceSchema } from "../src/lib/server/private-library-youtube-evidence";

const DEFAULT_INVENTORY = "var/private-library/inventory.v1.json";
const DEFAULT_YOUTUBE = "var/private-library/youtube.v1.json";
const DEFAULT_CACHE = "var/private-library/apple-search-cache.v1.json";
const DEFAULT_OUTPUT = "var/private-library/identity-suggestions.v1.json";

type Arguments = {
  help: boolean;
  inventoryPath: string;
  youtubePath: string;
  cachePath: string;
  outputPath: string;
  country: string;
  limit: number;
  refresh: boolean;
};

function requiredValue(args: readonly string[], index: number): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${args[index]} requires a value.`);
  return value;
}

export function parseIdentitySuggestionArguments(args: readonly string[]): Arguments {
  const result: Arguments = {
    help: false,
    inventoryPath: DEFAULT_INVENTORY,
    youtubePath: DEFAULT_YOUTUBE,
    cachePath: DEFAULT_CACHE,
    outputPath: DEFAULT_OUTPUT,
    country: "US",
    limit: APPLE_ITUNES_MAXIMUM_LIMIT,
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
    if (["--inventory", "--youtube", "--cache", "--output", "--country", "--limit"].includes(argument)) {
      const value = requiredValue(args, index);
      if (argument === "--inventory") result.inventoryPath = value;
      else if (argument === "--youtube") result.youtubePath = value;
      else if (argument === "--cache") result.cachePath = value;
      else if (argument === "--output") result.outputPath = value;
      else if (argument === "--country") result.country = value.toUpperCase();
      else result.limit = Number(value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown identity-suggestion option: ${argument}`);
  }
  return result;
}

const sha256 = (bytes: string) => createHash("sha256").update(bytes, "utf8").digest("hex");

async function readCache(filePath: string): Promise<AppleSearchCache> {
  try {
    return appleSearchCacheSchema.parse(JSON.parse(await readFile(filePath, "utf8")) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyAppleSearchCache();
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
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 50 * (2 ** attempt));
        });
      }
    }
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  return "written";
}

function helpText(): string {
  return `Usage: pnpm library:suggest [options]\n\nSearches Apple's public iTunes catalogue for review suggestions. Raw filenames\nand available raw YouTube titles are used only as search queries. Results remain\nunapproved suggestions; this command never changes audio or the database.\n\nOptions:\n  --inventory <path>  Inventory JSON (default ${DEFAULT_INVENTORY})\n  --youtube <path>    Optional YouTube evidence JSON (default ${DEFAULT_YOUTUBE})\n  --cache <path>      Resumable search cache (default ${DEFAULT_CACHE})\n  --output <path>     Suggestions JSON (default ${DEFAULT_OUTPUT})\n  --country <CC>      Apple storefront country (default US)\n  --limit <1-25>      Results per query (default ${APPLE_ITUNES_MAXIMUM_LIMIT})\n  --refresh           Refresh every cached Apple query\n  --help              Show this help\n`;
}

export async function suggestPrivateLibraryIdentitiesFromCli(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parseIdentitySuggestionArguments(args);
  if (parsed.help) {
    process.stdout.write(helpText());
    return;
  }
  const inventoryPath = path.resolve(parsed.inventoryPath);
  const youtubePath = path.resolve(parsed.youtubePath);
  const cachePath = path.resolve(parsed.cachePath);
  const outputPath = path.resolve(parsed.outputPath);
  const [inventoryBytes, youtubeBytes, initialCache] = await Promise.all([
    readFile(inventoryPath, "utf8"),
    readOptionalFile(youtubePath),
    readCache(cachePath),
  ]);
  const inventory = privateLibraryInventorySchema.parse(JSON.parse(inventoryBytes) as unknown);
  const youtubeEvidence = youtubeBytes === null
    ? undefined
    : privateLibraryYouTubeEvidenceSchema.parse(JSON.parse(youtubeBytes) as unknown);
  const inventorySha256 = sha256(inventoryBytes);
  if (youtubeEvidence && youtubeEvidence.inventorySha256 !== inventorySha256) {
    throw new Error(
      "youtube.v1.json belongs to a different inventory. Run pnpm library:hydrate again first.",
    );
  }

  process.stdout.write(
    `Checking ${inventory.entries.length} files against Apple (${parsed.country}, up to ${parsed.limit} results per query).\n`,
  );
  if (!youtubeEvidence) {
    process.stdout.write(
      "YouTube evidence is not available yet; using filenames only and marking every identity as pending.\n",
    );
  }
  let lastReportedCacheSize = initialCache.entries.length;
  const { suggestions, cache } = await buildPrivateLibraryIdentitySuggestions({
    inventory,
    inventorySha256,
    youtubeEvidence,
    youtubeEvidenceSha256: youtubeBytes === null ? undefined : sha256(youtubeBytes),
    cache: initialCache,
    client: createAppleItunesSearchClient(),
    country: parsed.country,
    queryLimit: parsed.limit,
    refresh: parsed.refresh,
    onCacheChanged: async (updatedCache) => {
      await writeJsonAtomically(cachePath, updatedCache);
      const cacheSize = updatedCache.entries.length;
      if (cacheSize === 1 || cacheSize - lastReportedCacheSize >= 10) {
        process.stdout.write(`Cached ${cacheSize} Apple search response${cacheSize === 1 ? "" : "s"}.\n`);
        lastReportedCacheSize = cacheSize;
      }
    },
  });
  await writeJsonAtomically(cachePath, cache);
  const writeResult = await writeJsonAtomically(outputPath, suggestions);

  process.stdout.write(
    `${writeResult === "unchanged" ? "Verified" : "Saved"} suggestions for ${suggestions.summary.files} files: `
      + `${suggestions.summary.withSuggestions} with candidates, `
      + `${suggestions.summary.pendingYouTubeEvidence} pending YouTube evidence.\n`,
  );
  process.stdout.write(
    `${suggestions.summary.highConfidenceCandidates} exact high-confidence candidate${suggestions.summary.highConfidenceCandidates === 1 ? "" : "s"} still require review.\n`,
  );
  process.stdout.write(`Suggestions: ${path.relative(process.cwd(), outputPath)}\n`);
  process.stdout.write("No songs were approved and no audio or database records were changed.\n");
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  suggestPrivateLibraryIdentitiesFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Identity suggestions failed."}\n`);
    process.exitCode = 1;
  });
}
