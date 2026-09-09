import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  privateLibraryInventorySchema,
  type PrivateLibraryInventory,
} from "../../src/lib/catalog/private-library-inventory";

export const SOURCE_AUDIO_INVENTORY_VERSION = 1 as const;
export const SOURCE_AUDIO_MINIMUM_DURATION_SECONDS = 24;
export const SOURCE_AUDIO_EXTENSIONS = [
  ".aac",
  ".flac",
  ".m4a",
  ".mp3",
  ".ogg",
  ".wav",
] as const;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const BRACKETED_YOUTUBE_ID = /\[([A-Za-z0-9_-]{11})\]/g;

export type SourceAudioFacts = {
  durationSeconds: number;
  sampleRateHz: number;
  channels: number;
};

export type SourceAudioInventory = PrivateLibraryInventory;
export type SourceAudioInventoryEntry = PrivateLibraryInventory["entries"][number];

export type SourceAudioInventoryIssue = {
  relativePath: string;
  code:
    | "DUPLICATE_HASH"
    | "DUPLICATE_VIDEO_ID"
    | "INVALID_VIDEO_ID"
    | "TOO_SHORT"
    | "UNREADABLE_AUDIO";
  message: string;
};

export class SourceAudioInventoryError extends Error {
  readonly issues: readonly SourceAudioInventoryIssue[];

  constructor(issues: readonly SourceAudioInventoryIssue[]) {
    super(
      `Source audio inventory failed with ${issues.length} validation ${issues.length === 1 ? "issue" : "issues"}.`,
    );
    this.name = "SourceAudioInventoryError";
    this.issues = issues;
  }
}

export type SourceAudioInventoryDependencies = {
  probeAudio: (filePath: string) => Promise<SourceAudioFacts>;
  hashFile: (filePath: string) => Promise<string>;
};

export type BuildSourceAudioInventoryOptions = {
  sourceRoot: string;
  displaySourceRoot?: string;
  minimumDurationSeconds?: number;
  dependencies?: Partial<SourceAudioInventoryDependencies>;
};

const portablePath = (value: string) => value.split(path.sep).join("/");

const roundDuration = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export const selectDefaultExcerptStart = (
  durationSeconds: number,
  excerptDurationSeconds = SOURCE_AUDIO_MINIMUM_DURATION_SECONDS,
): number => {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("durationSeconds must be a positive number.");
  }
  if (!Number.isFinite(excerptDurationSeconds) || excerptDurationSeconds <= 0) {
    throw new Error("excerptDurationSeconds must be a positive number.");
  }
  const latestStart = Math.max(0, durationSeconds - excerptDurationSeconds);
  const selectedStart = Math.min(durationSeconds * 0.35, latestStart);
  return Math.round(selectedStart * 1_000) / 1_000;
};

export const parseTerminalYouTubeId = (fileName: string): string | null => {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, -extension.length);
  const matches = [...stem.matchAll(BRACKETED_YOUTUBE_ID)];
  if (matches.length !== 1) return null;

  const match = matches[0];
  const videoId = match[1];
  if (
    !YOUTUBE_ID.test(videoId) ||
    match.index === undefined ||
    match.index + match[0].length !== stem.length
  ) {
    return null;
  }
  return videoId;
};

const supportedExtension = (
  fileName: string,
): (typeof SOURCE_AUDIO_EXTENSIONS)[number] | null => {
  const extension = path.extname(fileName).toLowerCase();
  return SOURCE_AUDIO_EXTENSIONS.includes(
    extension as (typeof SOURCE_AUDIO_EXTENSIONS)[number],
  )
    ? (extension as (typeof SOURCE_AUDIO_EXTENSIONS)[number])
    : null;
};

const findAudioFiles = async (root: string): Promise<string[]> => {
  const files: string[] = [];

  const visit = async (directory: string) => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && supportedExtension(entry.name)) {
        files.push(entryPath);
      }
    }
  };

  await visit(root);
  return files.sort((left, right) =>
    portablePath(path.relative(root, left)).localeCompare(
      portablePath(path.relative(root, right)),
      "en",
    ),
  );
};

export const sha256SourceAudioFile = async (filePath: string): Promise<string> => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
};

type CommandResult = {
  stdout: string;
  stderr: string;
};

const runFfprobe = async (
  command: string,
  args: readonly string[],
): Promise<CommandResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const maximumOutputBytes = 1024 * 1024;

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= maximumOutputBytes) stdout.push(chunk);
      else child.kill();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= maximumOutputBytes) stderr.push(chunk);
    });
    child.once("error", (error) => {
      reject(new Error(`Unable to start ${command}.`, { cause: error }));
    });
    child.once("close", (code) => {
      const stderrText = Buffer.concat(stderr).toString("utf8").trim();
      if (stdoutBytes > maximumOutputBytes) {
        reject(new Error(`${command} returned unexpectedly large output.`));
      } else if (code !== 0) {
        reject(
          new Error(
            `${command} exited with code ${code ?? "unknown"}${stderrText ? `: ${stderrText}` : "."}`,
          ),
        );
      } else {
        resolve({
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: stderrText,
        });
      }
    });
  });

type FfprobePayload = {
  streams?: Array<{
    sample_rate?: string;
    channels?: number;
  }>;
  format?: {
    duration?: string;
  };
};

export const probeSourceAudio = async (
  filePath: string,
  ffprobe = process.env.FFPROBE_PATH?.trim() || "ffprobe",
): Promise<SourceAudioFacts> => {
  const result = await runFfprobe(ffprobe, [
    "-v",
    "error",
    "-select_streams",
    "a:0",
    "-show_entries",
    "format=duration:stream=sample_rate,channels",
    "-of",
    "json",
    filePath,
  ]);

  let payload: FfprobePayload;
  try {
    payload = JSON.parse(result.stdout) as FfprobePayload;
  } catch (error) {
    throw new Error("ffprobe returned invalid JSON.", { cause: error });
  }

  const stream = payload.streams?.[0];
  const durationSeconds = Number(payload.format?.duration);
  const sampleRateHz = Number(stream?.sample_rate);
  const channels = Number(stream?.channels);
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    !Number.isInteger(sampleRateHz) ||
    sampleRateHz <= 0 ||
    !Number.isInteger(channels) ||
    channels <= 0
  ) {
    throw new Error("ffprobe did not find a valid audio stream and media facts.");
  }

  return {
    durationSeconds: roundDuration(durationSeconds),
    sampleRateHz,
    channels,
  };
};

const duplicateIssues = (
  entries: readonly SourceAudioInventoryEntry[],
  field: "sha256" | "youtubeVideoId",
): SourceAudioInventoryIssue[] => {
  const pathsByValue = new Map<string, string[]>();
  for (const entry of entries) {
    const value = field === "sha256" ? entry.source.sha256 : entry.youtubeVideoId;
    const paths = pathsByValue.get(value) ?? [];
    paths.push(entry.source.relativePath);
    pathsByValue.set(value, paths);
  }

  const issues: SourceAudioInventoryIssue[] = [];
  for (const [value, paths] of pathsByValue) {
    if (paths.length < 2) continue;
    const sortedPaths = [...paths].sort((left, right) => left.localeCompare(right, "en"));
    const code = field === "sha256" ? "DUPLICATE_HASH" : "DUPLICATE_VIDEO_ID";
    const label = field === "sha256" ? "content hash" : "YouTube video ID";
    for (const relativePath of sortedPaths) {
      issues.push({
        relativePath,
        code,
        message: `Duplicate ${label} ${value}; also used by ${sortedPaths
          .filter((candidate) => candidate !== relativePath)
          .join(", ")}.`,
      });
    }
  }
  return issues;
};

const sortIssues = (issues: SourceAudioInventoryIssue[]) =>
  issues.sort(
    (left, right) =>
      left.relativePath.localeCompare(right.relativePath, "en") ||
      left.code.localeCompare(right.code, "en"),
  );

export const buildSourceAudioInventory = async (
  options: BuildSourceAudioInventoryOptions,
): Promise<SourceAudioInventory> => {
  const sourceRoot = path.resolve(options.sourceRoot);
  const displaySourceRoot = portablePath(
    options.displaySourceRoot ??
      (path.relative(process.cwd(), sourceRoot) || "."),
  );
  const minimumDurationSeconds =
    options.minimumDurationSeconds ?? SOURCE_AUDIO_MINIMUM_DURATION_SECONDS;
  if (!Number.isFinite(minimumDurationSeconds) || minimumDurationSeconds <= 0) {
    throw new Error("minimumDurationSeconds must be a positive number.");
  }

  const dependencies: SourceAudioInventoryDependencies = {
    probeAudio: options.dependencies?.probeAudio ?? probeSourceAudio,
    hashFile: options.dependencies?.hashFile ?? sha256SourceAudioFile,
  };
  const files = await findAudioFiles(sourceRoot);
  const issues: SourceAudioInventoryIssue[] = [];
  const entries: SourceAudioInventoryEntry[] = [];

  for (const filePath of files) {
    const relativePath = portablePath(path.relative(sourceRoot, filePath));
    const videoId = parseTerminalYouTubeId(path.basename(filePath));
    if (!videoId) {
      issues.push({
        relativePath,
        code: "INVALID_VIDEO_ID",
        message:
          "Filename must end in exactly one [11-character YouTube ID] immediately before the extension.",
      });
      continue;
    }

    try {
      const [fileStats, sha256, facts] = await Promise.all([
        stat(filePath),
        dependencies.hashFile(filePath),
        dependencies.probeAudio(filePath),
      ]);
      if (facts.durationSeconds < minimumDurationSeconds) {
        issues.push({
          relativePath,
          code: "TOO_SHORT",
          message: `Audio is ${facts.durationSeconds} seconds; at least ${minimumDurationSeconds} seconds is required.`,
        });
        continue;
      }
      if (!/^[a-f0-9]{64}$/.test(sha256)) {
        throw new Error("The SHA-256 implementation returned an invalid digest.");
      }

      const extension = supportedExtension(filePath);
      if (!extension) throw new Error("The audio extension is not supported.");
      entries.push({
        youtubeVideoId: videoId,
        source: {
          relativePath,
          sha256,
          bytes: fileStats.size,
          extension,
          durationSeconds: roundDuration(facts.durationSeconds),
          sampleRateHz: facts.sampleRateHz,
          channels: facts.channels,
          excerptStartSeconds: selectDefaultExcerptStart(
            facts.durationSeconds,
            minimumDurationSeconds,
          ),
        },
        status: "AWAITING_METADATA",
      });
    } catch (error) {
      issues.push({
        relativePath,
        code: "UNREADABLE_AUDIO",
        message: error instanceof Error ? error.message : "Audio could not be read.",
      });
    }
  }

  issues.push(...duplicateIssues(entries, "youtubeVideoId"));
  issues.push(...duplicateIssues(entries, "sha256"));
  if (issues.length > 0) throw new SourceAudioInventoryError(sortIssues(issues));

  entries.sort((left, right) =>
    left.youtubeVideoId.localeCompare(right.youtubeVideoId, "en"),
  );
  return privateLibraryInventorySchema.parse({
    schemaVersion: SOURCE_AUDIO_INVENTORY_VERSION,
    sourceRoot: displaySourceRoot,
    entries,
  });
};

export const serializeSourceAudioInventory = (
  inventory: SourceAudioInventory,
): string => `${JSON.stringify(inventory, null, 2)}\n`;

export const writeSourceAudioInventoryAtomic = async (
  outputPath: string,
  inventory: SourceAudioInventory,
): Promise<"unchanged" | "written"> => {
  const absoluteOutputPath = path.resolve(outputPath);
  const body = serializeSourceAudioInventory(inventory);
  try {
    if ((await readFile(absoluteOutputPath, "utf8")) === body) return "unchanged";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
  }

  await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(absoluteOutputPath),
    `.${path.basename(absoluteOutputPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, body, { encoding: "utf8", flag: "wx" });
    await rename(temporaryPath, absoluteOutputPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  return "written";
};
