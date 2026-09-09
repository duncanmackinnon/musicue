import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { privateLibraryInventorySchema } from "./private-library-inventory";
import {
  parseSymbolicRecreationArguments,
  runSymbolicRecreation,
  type RunSymbolicRecreationOptions,
  type SymbolicRecreationArguments,
} from "./private-library-symbolic-recreation";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const positiveSafeIntegerSchema = z.number().int().positive().safe();

const BATCH_VALIDATION_VIDEO_ID = "AAAAAAAAAAA";
export const DEFAULT_SYMBOLIC_BATCH_REPORT_ROOT =
  "var/private-library/recreation-runs";
const RECREATION_VALUE_FLAGS = new Set([
  "--inventory",
  "--checkpoint-root",
  "--media-root",
  "--output-root",
  "--device",
  "--cfg-coef",
  "--beam-size",
  "--small-beam-size",
  "--medium-beam-size",
  "--small-dtype",
  "--medium-dtype",
  "--hybrid-runner-command",
  "--percussion-rescue-python",
  "--vocal-rescue-python",
  "--small-runner-command",
  "--renderer-command",
]);

export const SYMBOLIC_BATCH_MAXIMUM_ERROR_CHARACTERS = 1_200;

type SymbolicBatchRecreationArguments = Omit<
  SymbolicRecreationArguments,
  "help" | "videoId"
>;

export type SymbolicRecreationBatchArguments = {
  help: boolean;
  all: boolean;
  videoIds: string[];
  limit?: number;
  reportRoot: string;
  recreation: SymbolicBatchRecreationArguments;
};

export type SymbolicRecreationBatchTerminalStatus =
  | "HYBRID"
  | "SMALL_FALLBACK"
  | "FAILED";

export type SymbolicRecreationBatchItem = {
  videoId: string;
  status: SymbolicRecreationBatchTerminalStatus;
  disposition: "created" | "resumed" | null;
  destination: string | null;
  detail: string | null;
  /** The unabridged thrown message. It is written only to the ignored local run ledger. */
  failureReason: string | null;
};

export type SymbolicRecreationBatchProgress =
  | {
      type: "started";
      index: number;
      total: number;
      videoId: string;
    }
  | {
      type: "terminal";
      index: number;
      total: number;
      item: SymbolicRecreationBatchItem;
    };

export type SymbolicRecreationBatchSummary = {
  selected: number;
  processed: number;
  pending: number;
  interrupted: boolean;
  counts: Record<SymbolicRecreationBatchTerminalStatus, number>;
  items: SymbolicRecreationBatchItem[];
};

export type SymbolicRecreationBatchRunResult = {
  status: "created" | "resumed";
  destination: string;
  execution: "HYBRID" | "SMALL_FALLBACK";
  fallbackReason: string | null;
};

export type SymbolicRecreationBatchDependencies = {
  readInventory: (filePath: string) => Promise<unknown>;
  runRecreation: (
    options: RunSymbolicRecreationOptions,
  ) => Promise<SymbolicRecreationBatchRunResult>;
  onProgress?: (progress: SymbolicRecreationBatchProgress) => void;
  signal?: AbortSignal;
};

function requireValue(
  argumentsList: readonly string[],
  index: number,
  flag: string,
): string {
  const value = argumentsList[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function parsePrivateReportRoot(value: string): string {
  if (
    value.includes("\0")
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
  ) {
    throw new Error("--report-root must be a safe project-relative path under var/.");
  }
  const segments = value.split(/[\\/]/u);
  if (
    segments.length < 2
    || segments[0] !== "var"
    || segments.some((segment) => (
      segment.length === 0
      || segment === "."
      || segment === ".."
      || !/^[A-Za-z0-9._-]+$/u.test(segment)
    ))
  ) {
    throw new Error("--report-root must be a safe project-relative path under var/.");
  }
  return segments.join("/");
}

export function parseSymbolicRecreationBatchArguments(
  argumentsList: readonly string[],
): SymbolicRecreationBatchArguments {
  let help = false;
  let all = false;
  let limit: number | undefined;
  let reportRoot = DEFAULT_SYMBOLIC_BATCH_REPORT_ROOT;
  const videoIds: string[] = [];
  const recreationArguments: string[] = [];
  const seenSingletonFlags = new Set<string>();

  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--all") {
      if (all) throw new Error("Pass --all at most once.");
      all = true;
      continue;
    }
    if (argument === "--video-id") {
      const value = requireValue(argumentsList, index, argument);
      videoIds.push(youtubeVideoIdSchema.parse(value));
      index += 1;
      continue;
    }
    if (argument === "--limit") {
      if (limit !== undefined) throw new Error("Pass --limit at most once.");
      const value = requireValue(argumentsList, index, argument);
      limit = positiveSafeIntegerSchema.parse(Number(value));
      index += 1;
      continue;
    }
    if (argument === "--report-root") {
      if (seenSingletonFlags.has(argument)) {
        throw new Error("Pass --report-root at most once.");
      }
      reportRoot = parsePrivateReportRoot(requireValue(argumentsList, index, argument));
      seenSingletonFlags.add(argument);
      index += 1;
      continue;
    }
    if (argument === "--profile") {
      throw new Error("The batch command always uses the hybrid profile.");
    }
    if (RECREATION_VALUE_FLAGS.has(argument)) {
      if (seenSingletonFlags.has(argument)) {
        throw new Error(`Pass ${argument} at most once.`);
      }
      const value = requireValue(argumentsList, index, argument);
      seenSingletonFlags.add(argument);
      recreationArguments.push(argument, value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown symbolic batch option: ${argument}`);
  }

  if (new Set(videoIds).size !== videoIds.length) {
    throw new Error("Pass each --video-id at most once.");
  }
  if (!help && all === (videoIds.length > 0)) {
    throw new Error("Choose exactly one selection mode: --all or one or more --video-id values.");
  }

  const validated = parseSymbolicRecreationArguments([
    "--profile",
    "hybrid",
    ...recreationArguments,
    "--video-id",
    BATCH_VALIDATION_VIDEO_ID,
  ]);
  const { help: _help, videoId: _videoId, ...recreation } = validated;
  void _help;
  void _videoId;
  return { help, all, videoIds, limit, reportRoot, recreation };
}

export function selectSymbolicRecreationBatchVideoIds(
  inventoryInput: unknown,
  selection: Pick<SymbolicRecreationBatchArguments, "all" | "videoIds" | "limit">,
): string[] {
  const inventory = privateLibraryInventorySchema.parse(inventoryInput);
  const inventoryIds = new Set(inventory.entries.map((entry) => entry.youtubeVideoId));
  const unknownIds = selection.videoIds.filter((videoId) => !inventoryIds.has(videoId));
  if (unknownIds.length > 0) {
    throw new Error(`Video IDs are not in the inventory: ${unknownIds.join(", ")}`);
  }
  const requestedIds = new Set(selection.videoIds);
  const ordered = inventory.entries
    .filter((entry) => selection.all || requestedIds.has(entry.youtubeVideoId))
    .map((entry) => entry.youtubeVideoId);
  return selection.limit === undefined ? ordered : ordered.slice(0, selection.limit);
}

export function boundedSymbolicBatchError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const normalized = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim() || "Unknown recreation failure.";
  if (normalized.length <= SYMBOLIC_BATCH_MAXIMUM_ERROR_CHARACTERS) return normalized;
  const marker = " … [bounded] … ";
  const remaining = SYMBOLIC_BATCH_MAXIMUM_ERROR_CHARACTERS - marker.length;
  const headLength = Math.ceil(remaining * 0.7);
  return `${normalized.slice(0, headLength)}${marker}${normalized.slice(-(
    remaining - headLength
  ))}`;
}

export function exactSymbolicBatchFailureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const defaultDependencies: Pick<
  SymbolicRecreationBatchDependencies,
  "readInventory" | "runRecreation"
> = {
  readInventory: async (filePath) => JSON.parse(await readFile(filePath, "utf8")) as unknown,
  runRecreation: async (options) => {
    const result = await runSymbolicRecreation(options);
    if (
      result.manifest.execution !== "HYBRID"
      && result.manifest.execution !== "SMALL_FALLBACK"
    ) {
      throw new Error("The hybrid batch received a non-hybrid recreation result.");
    }
    return {
      status: result.status,
      destination: result.destination,
      execution: result.manifest.execution,
      fallbackReason: result.manifest.fallbackReason,
    };
  },
};

export async function runSymbolicRecreationBatch(
  arguments_: SymbolicRecreationBatchArguments,
  dependencies: Partial<SymbolicRecreationBatchDependencies> = {},
  projectRoot = process.cwd(),
): Promise<SymbolicRecreationBatchSummary> {
  if (arguments_.help) {
    return {
      selected: 0,
      processed: 0,
      pending: 0,
      interrupted: false,
      counts: { HYBRID: 0, SMALL_FALLBACK: 0, FAILED: 0 },
      items: [],
    };
  }
  const readInventory = dependencies.readInventory ?? defaultDependencies.readInventory;
  const runRecreation = dependencies.runRecreation ?? defaultDependencies.runRecreation;
  const inventoryPath = path.resolve(projectRoot, arguments_.recreation.inventoryPath);
  const inventory = await readInventory(inventoryPath);
  const videoIds = selectSymbolicRecreationBatchVideoIds(inventory, arguments_);
  const items: SymbolicRecreationBatchItem[] = [];

  for (const [offset, videoId] of videoIds.entries()) {
    if (dependencies.signal?.aborted) break;
    const index = offset + 1;
    dependencies.onProgress?.({ type: "started", index, total: videoIds.length, videoId });
    try {
      const result = await runRecreation({
        ...arguments_.recreation,
        help: false,
        videoId,
        projectRoot,
      });
      const item: SymbolicRecreationBatchItem = {
        videoId,
        status: result.execution,
        disposition: result.status,
        destination: result.destination,
        detail: result.fallbackReason,
        failureReason: null,
      };
      items.push(item);
    } catch (error) {
      const item: SymbolicRecreationBatchItem = {
        videoId,
        status: "FAILED",
        disposition: null,
        destination: null,
        detail: boundedSymbolicBatchError(error),
        failureReason: exactSymbolicBatchFailureReason(error),
      };
      items.push(item);
    }
    dependencies.onProgress?.({
      type: "terminal",
      index,
      total: videoIds.length,
      item: items.at(-1)!,
    });
  }

  const counts = items.reduce<SymbolicRecreationBatchSummary["counts"]>(
    (totals, item) => ({ ...totals, [item.status]: totals[item.status] + 1 }),
    { HYBRID: 0, SMALL_FALLBACK: 0, FAILED: 0 },
  );
  return {
    selected: videoIds.length,
    processed: items.length,
    pending: videoIds.length - items.length,
    interrupted: dependencies.signal?.aborted === true,
    counts,
    items,
  };
}
