import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import {
  privateLibrarySeparationCheckpointSchema,
  privateLibrarySeparationInputFingerprint,
  privateLibraryTechnicalSlug,
  type PrivateLibrarySeparationCheckpoint,
  type PrivateLibrarySeparationSettings,
} from "../src/lib/catalog/private-library-separation";
import {
  PRIVATE_AUDIO_DURATION_SECONDS,
  PRIVATE_AUDIO_GENERATOR_VERSION,
  PRIVATE_AUDIO_LIMITER_CEILING_DBFS,
  PRIVATE_AUDIO_SAMPLE_RATE,
  SEPARATION_ROLES,
  analyzeProgressiveMixes,
  createDemucsSeparator,
  createFfmpegAudioToolchain,
  generatePrivateAudioArrangement,
  selectMeaningfulSeparatedLayers,
  sha256File,
} from "./lib/private-audio-generator";

const DEFAULT_INVENTORY_PATH = "var/private-library/inventory.v1.json";
const DEFAULT_MEDIA_ROOT = "var/media/private";

const LAYERS = [
  { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
  { slot: 2, instrument: "Bass", label: "Separated bass line" },
  { slot: 3, instrument: "Accompaniment", label: "Separated instruments and accompaniment" },
  { slot: 4, instrument: "Vocals", label: "Separated lead and backing vocals" },
] as const;

type Arguments = {
  help: boolean;
  inventoryPath: string;
  mediaRoot: string;
  videoIds: string[];
  limit?: number;
  verifyExisting: boolean;
};

export function applyPrivateLibrarySeparationLimit<T>(
  entries: readonly T[],
  limit: number | undefined,
): T[] {
  return limit === undefined ? [...entries] : entries.slice(0, limit);
}

export function parsePrivateLibrarySeparationArguments(
  argumentsList: readonly string[],
): Arguments {
  const parsed: Arguments = {
    help: false,
    inventoryPath: DEFAULT_INVENTORY_PATH,
    mediaRoot: DEFAULT_MEDIA_ROOT,
    videoIds: [],
    verifyExisting: true,
  };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "--no-verify-existing") {
      parsed.verifyExisting = false;
      continue;
    }
    if (["--inventory", "--media-root", "--video-id", "--limit"].includes(argument)) {
      const value = argumentsList[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${argument} requires a value.`);
      }
      if (argument === "--inventory") parsed.inventoryPath = value;
      else if (argument === "--media-root") parsed.mediaRoot = value;
      else if (argument === "--video-id") parsed.videoIds.push(value);
      else {
        const limit = Number(value);
        if (!Number.isInteger(limit) || limit <= 0) {
          throw new Error("--limit must be a positive integer.");
        }
        parsed.limit = limit;
      }
      index += 1;
      continue;
    }
    throw new Error(`Unknown private-library separation option: ${argument}`);
  }
  return parsed;
}

function separationSettings(): PrivateLibrarySeparationSettings {
  const segmentSeconds = Number(process.env.MUSICUE_DEMUCS_SEGMENT ?? 6);
  const overlap = Number(process.env.MUSICUE_DEMUCS_OVERLAP ?? 0.25);
  const shifts = Number(process.env.MUSICUE_DEMUCS_SHIFTS ?? 1);
  const contextSeconds = Number(process.env.MUSICUE_DEMUCS_CONTEXT ?? 4);
  return {
    generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
    durationSeconds: PRIVATE_AUDIO_DURATION_SECONDS,
    sampleRate: PRIVATE_AUDIO_SAMPLE_RATE,
    model: process.env.MUSICUE_DEMUCS_MODEL?.trim() || "htdemucs_ft",
    device: process.env.MUSICUE_DEMUCS_DEVICE?.trim() || "auto",
    segmentSeconds,
    overlap,
    shifts,
    contextSeconds,
    roles: SEPARATION_ROLES,
  };
}

function safeSourcePath(sourceRoot: string, relativePath: string): string {
  const resolvedRoot = path.resolve(sourceRoot);
  const resolved = path.resolve(resolvedRoot, ...relativePath.split("/"));
  if (!resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Source path escapes its inventory root: ${relativePath}`);
  }
  return resolved;
}

function checkpointPath(
  mediaRoot: string,
  videoId: string,
  inputFingerprint: string,
): string {
  const identityDirectory = createHash("sha256")
    .update(videoId, "utf8")
    .digest("hex")
    .slice(0, 24);
  return path.join(
    mediaRoot,
    "checkpoints",
    identityDirectory,
    `${inputFingerprint}.json`,
  );
}

async function writeCheckpointAtomically(
  filePath: string,
  checkpoint: PrivateLibrarySeparationCheckpoint,
): Promise<void> {
  const parsed = privateLibrarySeparationCheckpointSchema.parse(checkpoint);
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  await writeFile(temporaryPath, `${JSON.stringify(parsed, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function readValidCheckpoint(
  filePath: string,
  expected: {
    youtubeVideoId: string;
    inputFingerprint: string;
    sourceSha256: string;
  },
  mediaRoot: string,
  verifyAssets: boolean,
): Promise<PrivateLibrarySeparationCheckpoint | null> {
  let checkpoint: PrivateLibrarySeparationCheckpoint;
  try {
    checkpoint = privateLibrarySeparationCheckpointSchema.parse(
      JSON.parse(await readFile(filePath, "utf8")) as unknown,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Invalid separation checkpoint ${filePath}.`, { cause: error });
  }
  if (
    checkpoint.youtubeVideoId !== expected.youtubeVideoId
    || checkpoint.inputFingerprint !== expected.inputFingerprint
    || checkpoint.source.sha256 !== expected.sourceSha256
  ) {
    throw new Error(`Separation checkpoint identity does not match ${expected.youtubeVideoId}.`);
  }
  for (const stem of checkpoint.arrangement.stems) {
    const assetPath = path.resolve(path.dirname(mediaRoot), ...stem.storageKey.split("/"));
    const expectedPrefix = `${path.resolve(path.dirname(mediaRoot), "private")}${path.sep}`;
    if (!assetPath.startsWith(expectedPrefix)) {
      throw new Error(`Checkpoint contains an unsafe storage key: ${stem.storageKey}`);
    }
    const assetStats = await stat(assetPath);
    if (assetStats.size !== stem.bytes) {
      throw new Error(`Separated asset size changed: ${stem.storageKey}`);
    }
    if (verifyAssets && await sha256File(assetPath) !== stem.sha256) {
      throw new Error(`Separated asset checksum changed: ${stem.storageKey}`);
    }
  }

  // The original bulk run used only an absolute -70 dBFS test. Re-evaluate
  // every existing checkpoint so a finite Demucs residual cannot remain a
  // paid reveal. This metadata/WAV migration avoids rerunning Demucs for the
  // completed corpus. A rare mix that would exceed the limiter after removing
  // a middle role falls back to full regeneration.
  const selection = selectMeaningfulSeparatedLayers(
    checkpoint.arrangement.stems.map((stem) => ({
      role: stem.role,
      rmsDbfs: stem.rmsDbfs,
      stem,
    })),
  );
  if (selection.layers.length < 2) {
    throw new Error(
      `${expected.youtubeVideoId} has only ${selection.layers.length} meaningful separated role${selection.layers.length === 1 ? "" : "s"}; at least 2 are required.`,
    );
  }
  const selectedStems = selection.layers.map((layer, index) => ({
    ...layer.stem,
    slot: index + 1,
  }));
  const rolesChanged = selectedStems.length !== checkpoint.arrangement.stems.length
    || selectedStems.some(
      (stem, index) => stem.role !== checkpoint.arrangement.stems[index]?.role,
    );
  let progressiveMixes = checkpoint.arrangement.progressiveMixes;
  if (rolesChanged) {
    const audioTools = createFfmpegAudioToolchain();
    const signals = await Promise.all(selectedStems.map((stem) => {
      const assetPath = path.resolve(
        path.dirname(mediaRoot),
        ...stem.storageKey.split("/"),
      );
      return audioTools.decodeStereoFloat({
        filePath: assetPath,
        durationSeconds: PRIVATE_AUDIO_DURATION_SECONDS,
      });
    }));
    progressiveMixes = analyzeProgressiveMixes(signals);
    const ceiling = 10 ** (PRIVATE_AUDIO_LIMITER_CEILING_DBFS / 20);
    if (progressiveMixes.some((mix) => mix.peak > ceiling + 1e-6)) {
      return null;
    }
  }
  const reconciled = privateLibrarySeparationCheckpointSchema.parse({
    ...checkpoint,
    arrangement: {
      ...checkpoint.arrangement,
      progressiveMixes,
      meaningfulRolePolicy: selection.policy,
      stems: selectedStems,
    },
  });
  if (
    rolesChanged
    || JSON.stringify(checkpoint.arrangement.meaningfulRolePolicy)
      !== JSON.stringify(selection.policy)
  ) {
    await writeCheckpointAtomically(filePath, reconciled);
  }
  return reconciled;
}

export async function separatePrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parsePrivateLibrarySeparationArguments(argumentsList);
  if (arguments_.help) {
    process.stdout.write(`Usage: pnpm library:separate [options]\n\nSeparates the inventoried local recordings into aligned 24-second stems. Work\nis checkpointed after every track and resumes without replacing completed work.\n\nOptions:\n  --inventory <path>       Inventory JSON (default ${DEFAULT_INVENTORY_PATH})\n  --media-root <path>      Private media root (default ${DEFAULT_MEDIA_ROOT})\n  --video-id <id>          Process one exact ID (repeatable)\n  --limit <count>          Process at most this many selected entries\n  --no-verify-existing     Trust checkpoint file sizes instead of rehashing WAVs\n  --help                   Show this help\n`);
    return;
  }
  const inventoryPath = path.resolve(arguments_.inventoryPath);
  const inventory = privateLibraryInventorySchema.parse(
    JSON.parse(await readFile(inventoryPath, "utf8")) as unknown,
  );
  const sourceRoot = path.resolve(process.cwd(), ...inventory.sourceRoot.split("/"));
  const mediaRoot = path.resolve(arguments_.mediaRoot);
  const selectedIds = new Set(arguments_.videoIds);
  const unknownIds = [...selectedIds].filter(
    (videoId) => !inventory.entries.some((entry) => entry.youtubeVideoId === videoId),
  );
  if (unknownIds.length > 0) {
    throw new Error(`Video IDs are not in the inventory: ${unknownIds.join(", ")}`);
  }
  const filteredEntries = inventory.entries.filter(
    (entry) => selectedIds.size === 0 || selectedIds.has(entry.youtubeVideoId),
  );
  const entries = applyPrivateLibrarySeparationLimit(
    filteredEntries,
    arguments_.limit,
  );
  const settings = separationSettings();
  let separated = 0;
  let skipped = 0;
  const failures: Array<{ videoId: string; message: string }> = [];

  for (const [index, entry] of entries.entries()) {
    const inputFingerprint = privateLibrarySeparationInputFingerprint({
      youtubeVideoId: entry.youtubeVideoId,
      sourceSha256: entry.source.sha256,
      excerptStartSeconds: entry.source.excerptStartSeconds,
      settings,
    });
    const destination = checkpointPath(
      mediaRoot,
      entry.youtubeVideoId,
      inputFingerprint,
    );
    process.stdout.write(
      `[${index + 1}/${entries.length}] ${entry.youtubeVideoId}: `,
    );
    try {
      const existing = await readValidCheckpoint(destination, {
        youtubeVideoId: entry.youtubeVideoId,
        inputFingerprint,
        sourceSha256: entry.source.sha256,
      }, mediaRoot, arguments_.verifyExisting);
      if (existing) {
        skipped += 1;
        process.stdout.write("checkpoint verified; skipped.\n");
        continue;
      }

      const sourcePath = safeSourcePath(sourceRoot, entry.source.relativePath);
      const [sourceStats, currentHash] = await Promise.all([
        stat(sourcePath),
        sha256File(sourcePath),
      ]);
      if (sourceStats.size !== entry.source.bytes || currentHash !== entry.source.sha256) {
        throw new Error("Source recording changed after inventory; run pnpm library:scan again.");
      }
      process.stdout.write("separating…\n");
      const arrangement = await generatePrivateAudioArrangement(mediaRoot, {
        song: {
          slug: privateLibraryTechnicalSlug(entry.youtubeVideoId),
          stems: LAYERS,
        },
        source: {
          filePath: sourcePath,
          displayPath: entry.source.relativePath,
          excerptStartSeconds: entry.source.excerptStartSeconds,
          sha256: entry.source.sha256,
          bytes: entry.source.bytes,
          durationSeconds: entry.source.durationSeconds,
        },
        durationSeconds: settings.durationSeconds,
        contextSeconds: settings.contextSeconds,
        separator: createDemucsSeparator({
          model: settings.model,
          device: settings.device as "auto" | "cpu" | "cuda",
          segmentSeconds: settings.segmentSeconds,
          overlap: settings.overlap,
          shifts: settings.shifts,
          contextSeconds: settings.contextSeconds,
        }),
      });
      const checkpoint = privateLibrarySeparationCheckpointSchema.parse({
        schemaVersion: 1,
        youtubeVideoId: entry.youtubeVideoId,
        inputFingerprint,
        source: entry.source,
        completedAt: new Date().toISOString(),
        arrangement,
      });
      await writeCheckpointAtomically(destination, checkpoint);
      separated += 1;
      process.stdout.write(`${entry.youtubeVideoId}: checkpoint saved.\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ videoId: entry.youtubeVideoId, message });
      process.stderr.write(`${entry.youtubeVideoId}: ${message}\n`);
    }
  }

  process.stdout.write(
    `Separation summary: ${separated} completed, ${skipped} already complete, ${failures.length} failed.\n`,
  );
  if (failures.length > 0) {
    throw new Error(
      `${failures.length} track${failures.length === 1 ? "" : "s"} failed; rerun the same command to retry only incomplete work.`,
    );
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  separatePrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
