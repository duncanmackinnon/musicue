import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  discoveredYouTubeCorpusSnapshotSchema,
  type DiscoveredYouTubeCorpusSnapshot,
} from "../src/lib/catalog/youtube-corpus";
import {
  DEFAULT_YOUTUBE_CHART_PLAYLISTS,
  pullYouTubeCorpus,
  type YouTubeCorpusPlaylistSource,
} from "./lib/youtube-corpus-pull";

const argumentsList = process.argv.slice(2);
const valuesFor = (name: string) => argumentsList.flatMap((value, index) =>
  value === name && argumentsList[index + 1] ? [argumentsList[index + 1]] : []);
const firstValue = (name: string) => valuesFor(name)[0];

function positiveInteger(name: string, fallback: number): number {
  const raw = firstValue(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
}

function outputPath(): string {
  return path.resolve(firstValue("--output") ?? "var/corpus/youtube/discovered.v1.json");
}

async function readPreviousSnapshot(filePath: string): Promise<DiscoveredYouTubeCorpusSnapshot | null> {
  let source: string;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const raw = JSON.parse(source) as unknown;
  const parsed = discoveredYouTubeCorpusSnapshotSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const candidates = raw && typeof raw === "object" && "candidates" in raw
    ? (raw as { candidates?: unknown }).candidates
    : undefined;
  const containsLegacyWatchEvidence = Array.isArray(candidates)
    && candidates.some((candidate) => candidate !== null
      && typeof candidate === "object"
      && "hydrationMethod" in candidate
      && candidate.hydrationMethod === "YOUTUBE_WATCH_PAGE");
  if (containsLegacyWatchEvidence) {
    process.stdout.write(
      "Ignoring the legacy watch-page snapshot; every candidate will be refreshed through YouTube Data API v3.\n",
    );
    return null;
  }
  throw parsed.error;
}

async function writeSnapshot(
  filePath: string,
  snapshot: DiscoveredYouTubeCorpusSnapshot,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  await writeFile(temporaryPath, serialized, { encoding: "utf8", flag: "wx" });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "EPERM") throw error;
    // Windows can refuse an atomic replacement when the destination exists.
    // Keep the fully serialized temporary file until the fallback write ends.
    await writeFile(filePath, serialized, "utf8");
    await rm(temporaryPath, { force: true });
  }
}

export async function pullYouTubeCorpusFromCli(): Promise<void> {
  if (argumentsList.includes("--help")) {
    process.stdout.write(`Usage: pnpm corpus:pull [options]

Pulls raw metadata from official YouTube music-chart sources. It does not
download audio and it does not infer song titles, artists, or release years.

Options:
  --playlist <id>        Override the five default Top 100 chart playlists (repeatable)
  --region <CC>          Add Data API most-popular music discovery (repeatable)
  --limit <count>        Stop after the highest-ranked unique candidates
  --refresh-hours <n>    Reuse metadata newer than this many hours (default 24)
  --output <path>        Snapshot path (default var/corpus/youtube/discovered.v1.json)
  --help                 Show this help
`);
    return;
  }

  const requestedPlaylists = valuesFor("--playlist");
  const playlistSources: YouTubeCorpusPlaylistSource[] = requestedPlaylists.length > 0
    ? requestedPlaylists.map((playlistId) => ({ playlistId }))
    : DEFAULT_YOUTUBE_CHART_PLAYLISTS.map((source) => ({ ...source }));
  const regionCodes = [...new Set(valuesFor("--region").map((value) => value.toUpperCase()))];
  for (const regionCode of regionCodes) {
    if (!/^[A-Z]{2}$/u.test(regionCode)) throw new Error(`Invalid YouTube region code: ${regionCode}`);
  }
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "YouTube corpus pulling requires YOUTUBE_API_KEY in .env.local. "
        + "Enable YouTube Data API v3 and add a server-only API key before retrying.",
    );
  }
  const filePath = outputPath();
  const previousSnapshot = await readPreviousSnapshot(filePath);
  const refreshHours = positiveInteger("--refresh-hours", 24);
  const limitValue = firstValue("--limit");
  const limit = limitValue === undefined ? undefined : positiveInteger("--limit", 1);

  process.stdout.write(
    `Discovering YouTube chart videos from ${playlistSources.length} playlist${playlistSources.length === 1 ? "" : "s"}`
      + `${regionCodes.length > 0 ? ` and ${regionCodes.length} regional API chart${regionCodes.length === 1 ? "" : "s"}` : ""}.\n`,
  );
  process.stdout.write(
    "YouTube Data API v3 will supply playlist membership, exact video metadata, and view counts.\n",
  );

  let checkpointQueue = Promise.resolve();
  let lastCheckpoint = 0;
  const result = await pullYouTubeCorpus({
    playlistSources,
    regionCodes,
    apiKey,
    limit,
    maxReuseAgeMs: refreshHours * 60 * 60 * 1_000,
    previousSnapshot,
    onProgress: ({ snapshot, completed, total }) => {
      if (completed < total && completed - lastCheckpoint < 10) return checkpointQueue;
      lastCheckpoint = completed;
      checkpointQueue = checkpointQueue.then(async () => {
        await writeSnapshot(filePath, snapshot);
        process.stdout.write(`Verified ${completed}/${total} candidate videos.\n`);
      });
      return checkpointQueue;
    },
  });
  await checkpointQueue;
  await writeSnapshot(filePath, result.snapshot);

  process.stdout.write(
    `Saved ${result.snapshot.candidates.length} real YouTube candidates to ${path.relative(process.cwd(), filePath)}.\n`,
  );
  if (result.reusedCandidateCount > 0) {
    process.stdout.write(`Reused ${result.reusedCandidateCount} fresh verified records.\n`);
  }
  if (result.unavailableVideoIds.length > 0) {
    process.stdout.write(`YouTube reported ${result.unavailableVideoIds.length} unavailable videos; they were omitted.\n`);
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  pullYouTubeCorpusFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
    process.exitCode = 1;
  });
}
