import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { z } from "zod";

import { PRIVATE_LIBRARY_SONGS } from "../../src/data/private-library";
import {
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
  PRIVATE_AUDIO_SOURCE_EXTENSIONS,
} from "../../src/lib/catalog/private-audio-contract";

export {
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
} from "../../src/lib/catalog/private-audio-contract";

export const PRIVATE_AUDIO_SAMPLE_RATE = 44_100;
export const PRIVATE_AUDIO_CHANNELS = 2;
export const PRIVATE_AUDIO_BITS_PER_SAMPLE = 24;
export const PRIVATE_AUDIO_DURATION_SECONDS = 24;
export const PRIVATE_AUDIO_FRAME_COUNT =
  PRIVATE_AUDIO_SAMPLE_RATE * PRIVATE_AUDIO_DURATION_SECONDS;
export const PRIVATE_AUDIO_LIMITER_CEILING_DBFS = -1.5;
export const PRIVATE_AUDIO_MINIMUM_MEANINGFUL_STEM_RMS_DBFS = -70;
/**
 * A separated role also has to sit close enough to the strongest role to be
 * useful as a game cue. Demucs can emit finite residual/noise well above the
 * absolute silence floor; treating that residue as a paid reveal is not
 * truthful to the player.
 */
export const PRIVATE_AUDIO_MAXIMUM_MEANINGFUL_STEM_RMS_DROP_DB = 30;
export const PRIVATE_AUDIO_MEANINGFUL_ROLE_POLICY_VERSION = 2;

export const SEPARATION_ROLES = ["drums", "bass", "other", "vocals"] as const;

type TrackSlug = string;
export type SeparationRole = (typeof SEPARATION_ROLES)[number];

export type PrivateAudioArrangementDefinition = {
  /** Stable, path-safe technical key. It must not be derived from mutable display text. */
  slug: string;
  /** Optional reviewed catalogue fields. Unreviewed bulk audio deliberately omits them. */
  title?: string;
  artist?: string;
  releaseYear?: number;
  stems: readonly {
    slot: number;
    instrument: string;
    label: string;
  }[];
};

export type StereoSignal = {
  left: Float32Array;
  right: Float32Array;
};

export type SignalAnalysis = {
  peak: number;
  peakDbfs: number;
  rms: number;
  rmsDbfs: number;
  dcOffset: number;
  crestFactor: number;
  stereoDifferenceRms: number;
};

export type ProgressiveMixAnalysis = {
  revealedStems: number;
  peak: number;
  peakDbfs: number;
  rms: number;
  rmsDbfs: number;
};

export type PcmWavHeader = {
  riff: string;
  wave: string;
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataBytes: number;
  frameCount: number;
  durationSeconds: number;
};

export type PrivateStemManifest = {
  slot: number;
  role: SeparationRole;
  instrument: string;
  label: string;
  fileName: string;
  relativePath: string;
  storageKey: string;
  sha256: string;
  bytes: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  frameCount: number;
  durationSeconds: number;
  peakDbfs: number;
  rmsDbfs: number;
  dcOffset: number;
  crestFactor: number;
  stereoDifferenceRms: number;
  waveformPeaks: number[];
};

export type PrivateArrangementManifest = {
  slug: string;
  title?: string;
  artist?: string;
  releaseYear?: number;
  durationSeconds: number;
  commonMixGain: number;
  limiterCeilingDbfs: number;
  progressiveMixes: ProgressiveMixAnalysis[];
  source: {
    fileName: string;
    sha256: string;
    bytes: number;
    excerptStartSeconds: number;
    excerptDurationSeconds: number;
  };
  separation: SeparationMetadata;
  reconstruction: {
    correlation: number;
    relativeErrorDb: number;
  };
  meaningfulRolePolicy: MeaningfulRolePolicy;
  stems: PrivateStemManifest[];
};

export type MeaningfulRolePolicy = {
  version: typeof PRIVATE_AUDIO_MEANINGFUL_ROLE_POLICY_VERSION;
  absoluteMinimumRmsDbfs: number;
  maximumBelowStrongestRmsDb: number;
  strongestRmsDbfs: number;
  includedRoles: SeparationRole[];
};

export type PrivateAudioManifest = {
  generator: typeof PRIVATE_AUDIO_GENERATOR;
  generatorVersion: number;
  generatedAt: null;
  provenance: {
    visibility: "PRIVATE_PERSONAL_LIBRARY";
    sourceAudioUsed: true;
    separatedSourceAudio: true;
    description: string;
  };
  format: {
    codec: "PCM";
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    frameCount: number;
    durationSeconds: number;
  };
  arrangements: PrivateArrangementManifest[];
};

export type SourceEntry = {
  filePath: string;
  displayPath: string;
  excerptStartSeconds: number;
  sha256: string;
  bytes: number;
  durationSeconds: number;
};

export type SeparationMetadata = {
  engine: "demucs" | "test" | "external";
  version: string;
  model: string;
  device: string;
  segmentSeconds: number;
  overlap: number;
  shifts: number;
  contextSeconds: number;
  runtime: {
    torchVersion: string | null;
    sampleRate: number;
  };
};

export type StemSeparatorRequest = {
  excerptPath: string;
  workDirectory: string;
  slug: TrackSlug;
};

export type StemSeparatorResult = {
  stems: Record<SeparationRole, string>;
  metadata: SeparationMetadata;
};

export type StemSeparator = (
  request: StemSeparatorRequest,
) => Promise<StemSeparatorResult>;

export type AudioToolchain = {
  probeDuration(filePath: string): Promise<number>;
  extractExcerpt(input: {
    sourcePath: string;
    destinationPath: string;
    startSeconds: number;
    durationSeconds: number;
  }): Promise<void>;
  decodeStereoFloat(input: {
    filePath: string;
    durationSeconds: number;
    startSeconds?: number;
  }): Promise<StereoSignal>;
};

type SourceMapFile = {
  version: 1;
  songs: Partial<Record<TrackSlug, { file: string; startSeconds: number }>>;
};

const sourceMapSchema = z.object({
  version: z.literal(1),
  songs: z.record(
    z.string(),
    z.object({
      file: z.string().trim().min(1),
      startSeconds: z.number().finite().min(0).default(0),
    }).strict(),
  ),
}).strict();

const PCM_24_MAX = 8_388_607;
const PCM_24_MIN = -8_388_608;

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const linearToDb = (value: number) =>
  value > 0 ? 20 * Math.log10(value) : Number.NEGATIVE_INFINITY;

const dbToLinear = (value: number) => 10 ** (value / 20);

const rounded = (value: number, digits = 6) => {
  const result = Number.isFinite(value) ? Number(value.toFixed(digits)) : value;
  return Object.is(result, -0) ? 0 : result;
};

const safeFileSegment = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "stem";

const fileExists = async (filePath: string) => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

export const sha256File = async (filePath: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
};

type CommandResult = {
  stdout: Buffer;
  stderr: string;
};

const runCommand = async (
  command: string,
  args: readonly string[],
  options: {
    cwd?: string;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  } = {},
): Promise<CommandResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow: Error | null = null;

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > (options.maxStdoutBytes ?? 2 * 1024 * 1024)) {
        overflow = new Error(`${command} produced too much output.`);
        child.kill();
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= (options.maxStderrBytes ?? 2 * 1024 * 1024)) {
        stderr.push(chunk);
      }
    });
    child.on("error", (error) => {
      reject(
        new Error(
          `Unable to start ${command}. Install the local audio prerequisites described in README.md.`,
          { cause: error },
        ),
      );
    });
    child.on("close", (code) => {
      if (overflow) {
        reject(overflow);
        return;
      }
      const stderrText = Buffer.concat(stderr).toString("utf8").trim();
      if (code !== 0) {
        reject(
          new Error(
            `${command} exited with code ${code ?? "unknown"}${stderrText ? `:\n${stderrText}` : "."}`,
          ),
        );
        return;
      }
      resolve({ stdout: Buffer.concat(stdout), stderr: stderrText });
    });
  });

export const createFfmpegAudioToolchain = (
  options: { ffmpeg?: string; ffprobe?: string } = {},
): AudioToolchain => {
  const ffmpeg = options.ffmpeg ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const ffprobe = options.ffprobe ?? process.env.FFPROBE_PATH ?? "ffprobe";

  return {
    async probeDuration(filePath) {
      const result = await runCommand(ffprobe, [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ]);
      const duration = Number(result.stdout.toString("utf8").trim());
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error(`Could not determine the duration of ${filePath}.`);
      }
      return duration;
    },

    async extractExcerpt({
      sourcePath,
      destinationPath,
      startSeconds,
      durationSeconds,
    }) {
      await runCommand(ffmpeg, [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        sourcePath,
        "-ss",
        String(startSeconds),
        "-t",
        String(durationSeconds),
        "-map_metadata",
        "-1",
        "-vn",
        "-sn",
        "-dn",
        "-ar",
        String(PRIVATE_AUDIO_SAMPLE_RATE),
        "-ac",
        String(PRIVATE_AUDIO_CHANNELS),
        "-c:a",
        "pcm_f32le",
        "-af",
        `apad=whole_dur=${durationSeconds}`,
        "-y",
        destinationPath,
      ]);
    },

    async decodeStereoFloat({ filePath, durationSeconds, startSeconds = 0 }) {
      const frameCount = Math.round(PRIVATE_AUDIO_SAMPLE_RATE * durationSeconds);
      const expectedBytes = frameCount * PRIVATE_AUDIO_CHANNELS * 4;
      const startFrame = Math.round(startSeconds * PRIVATE_AUDIO_SAMPLE_RATE);
      const endFrame = startFrame + frameCount;
      const result = await runCommand(ffmpeg, [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        filePath,
        "-vn",
        "-sn",
        "-dn",
        "-ar",
        String(PRIVATE_AUDIO_SAMPLE_RATE),
        "-ac",
        String(PRIVATE_AUDIO_CHANNELS),
        "-af",
        `atrim=start_sample=${startFrame}:end_sample=${endFrame},asetpts=N/SR/TB`,
        "-f",
        "f32le",
        "-c:a",
        "pcm_f32le",
        "pipe:1",
      ], { maxStdoutBytes: expectedBytes + 4096 });
      if (result.stdout.length !== expectedBytes) {
        throw new Error(
          `${filePath} decoded to ${result.stdout.length} bytes; expected exactly ${expectedBytes} for the shared timeline.`,
        );
      }
      const left = new Float32Array(frameCount);
      const right = new Float32Array(frameCount);
      for (let frame = 0; frame < frameCount; frame += 1) {
        const offset = frame * 8;
        left[frame] = result.stdout.readFloatLE(offset);
        right[frame] = result.stdout.readFloatLE(offset + 4);
      }
      return { left, right };
    },
  };
};

const findFilesRecursively = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await findFilesRecursively(entryPath)));
    else if (entry.isFile()) files.push(entryPath);
  }
  return files;
};

const demucsCommand = () => {
  const wrapperPath = path.resolve(process.cwd(), "tools/audio-separation/separate.py");
  const python = process.env.MUSICUE_DEMUCS_PYTHON?.trim();
  if (python) return { command: python, prefix: [wrapperPath] };
  const executable = process.env.MUSICUE_DEMUCS_COMMAND?.trim();
  if (executable) return { command: executable, prefix: [] as string[] };
  return {
    command: process.env.UV_PATH?.trim() || "uv",
    prefix: [
      "run",
      "--project",
      path.resolve(process.cwd(), "tools/audio-separation"),
      "python",
      wrapperPath,
    ],
  };
};

export const createDemucsSeparator = (
  options: {
    model?: string;
    device?: "auto" | "cpu" | "cuda";
    segmentSeconds?: number;
    overlap?: number;
    shifts?: number;
    contextSeconds?: number;
  } = {},
): StemSeparator => {
  const model = options.model ?? process.env.MUSICUE_DEMUCS_MODEL ?? "htdemucs_ft";
  const device = options.device ??
    (process.env.MUSICUE_DEMUCS_DEVICE as "auto" | "cpu" | "cuda" | undefined) ??
    "auto";
  const segmentSeconds = options.segmentSeconds ?? 6;
  const overlap = options.overlap ?? 0.25;
  const shifts = options.shifts ?? 1;
  const contextSeconds = options.contextSeconds ?? 4;

  if (!(["auto", "cpu", "cuda"] as const).includes(device)) {
    throw new Error("MUSICUE_DEMUCS_DEVICE must be auto, cpu, or cuda.");
  }
  if (!Number.isFinite(segmentSeconds) || segmentSeconds <= 0 || segmentSeconds > 7.8) {
    throw new Error("The Demucs segment length must be between 0 and 7.8 seconds.");
  }
  if (!Number.isFinite(overlap) || overlap < 0 || overlap >= 1) {
    throw new Error("The Demucs overlap must be at least 0 and less than 1.");
  }
  if (!Number.isInteger(shifts) || shifts < 0 || shifts > 10) {
    throw new Error("The Demucs shifts value must be an integer from 0 to 10.");
  }
  if (!Number.isFinite(contextSeconds) || contextSeconds < 0 || contextSeconds > 10) {
    throw new Error("The separation context must be between 0 and 10 seconds.");
  }

  return async ({ excerptPath, workDirectory }) => {
    const outputDirectory = path.join(workDirectory, "demucs-output");
    await mkdir(outputDirectory, { recursive: true });
    const runner = demucsCommand();
    const commonArgs = [
      ...runner.prefix,
      "--input",
      excerptPath,
      "--output",
      outputDirectory,
      "--model",
      model,
      "--segment",
      String(segmentSeconds),
      "--overlap",
      String(overlap),
      "--shifts",
      String(shifts),
    ];
    const run = (selectedDevice: "auto" | "cpu" | "cuda") =>
      runCommand(runner.command, [
        ...commonArgs,
        "--device",
        selectedDevice,
      ], { maxStdoutBytes: 4 * 1024 * 1024, maxStderrBytes: 4 * 1024 * 1024 });

    let commandResult: CommandResult;
    try {
      commandResult = await run(device);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (device !== "auto" || !/cuda|out of memory|cublas|cudnn/iu.test(message)) {
        throw new Error(
          `Demucs separation failed. Run \"uv sync --project tools/audio-separation\" and verify ffmpeg is installed.\n${message}`,
          { cause: error },
        );
      }
      process.stderr.write("Demucs could not use CUDA; retrying this excerpt on CPU.\n");
      await rm(outputDirectory, { recursive: true, force: true });
      await mkdir(outputDirectory, { recursive: true });
      commandResult = await run("cpu");
    }

    const outputFiles = await findFilesRecursively(outputDirectory);
    const stems = Object.fromEntries(
      SEPARATION_ROLES.map((role) => {
        const matches = outputFiles.filter(
          (filePath) => path.basename(filePath).toLowerCase() === `${role}.wav`,
        );
        if (matches.length !== 1) {
          throw new Error(
            `Demucs produced ${matches.length} ${role} stems; expected exactly one.`,
          );
        }
        return [role, matches[0]];
      }),
    ) as Record<SeparationRole, string>;

    let runtimeMetadata: {
      device?: string;
      demucsVersion?: string;
      torchVersion?: string;
      sampleRate?: number;
    } = {};
    const metadataLine = commandResult.stdout
      .toString("utf8")
      .split(/\r?\n/u)
      .findLast((line) => line.startsWith("MUSICUE_SEPARATOR_METADATA="));
    if (metadataLine) {
      runtimeMetadata = JSON.parse(metadataLine.slice("MUSICUE_SEPARATOR_METADATA=".length)) as {
        device?: string;
        demucsVersion?: string;
        torchVersion?: string;
        sampleRate?: number;
      };
    }
    return {
      stems,
      metadata: {
        engine: "demucs",
        version: runtimeMetadata.demucsVersion ?? "4.0.1",
        model,
        device: runtimeMetadata.device ?? device,
        segmentSeconds,
        overlap,
        shifts,
        contextSeconds,
        runtime: {
          torchVersion: runtimeMetadata.torchVersion ?? null,
          sampleRate: runtimeMetadata.sampleRate ?? PRIVATE_AUDIO_SAMPLE_RATE,
        },
      },
    };
  };
};

export function analyzeStereoSignal(signal: StereoSignal): SignalAnalysis {
  if (signal.left.length !== signal.right.length) {
    throw new Error("Stereo channels must contain the same number of frames.");
  }
  let peak = 0;
  let sumSquares = 0;
  let sum = 0;
  let differenceSquares = 0;
  for (let frame = 0; frame < signal.left.length; frame += 1) {
    const left = signal.left[frame];
    const right = signal.right[frame];
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
      throw new Error(`Non-finite audio sample at frame ${frame}.`);
    }
    peak = Math.max(peak, Math.abs(left), Math.abs(right));
    sumSquares += left * left + right * right;
    sum += left + right;
    const difference = left - right;
    differenceSquares += difference * difference;
  }
  const sampleCount = Math.max(1, signal.left.length * 2);
  const rms = Math.sqrt(sumSquares / sampleCount);
  return {
    peak,
    peakDbfs: linearToDb(peak),
    rms,
    rmsDbfs: linearToDb(rms),
    dcOffset: sum / sampleCount,
    crestFactor: rms > 0 ? peak / rms : 0,
    stereoDifferenceRms: Math.sqrt(differenceSquares / Math.max(1, signal.left.length)),
  };
}

export function selectMeaningfulSeparatedLayers<
  T extends { role: SeparationRole; rmsDbfs: number },
>(layers: readonly T[]): { layers: T[]; policy: MeaningfulRolePolicy } {
  const finiteLevels = layers
    .map((layer) => layer.rmsDbfs)
    .filter(Number.isFinite);
  const strongestRmsDbfs = finiteLevels.length > 0
    ? Math.max(...finiteLevels)
    : Number.NEGATIVE_INFINITY;
  const relativeFloor = strongestRmsDbfs
    - PRIVATE_AUDIO_MAXIMUM_MEANINGFUL_STEM_RMS_DROP_DB;
  const included = layers.filter((layer) =>
    Number.isFinite(layer.rmsDbfs)
      && layer.rmsDbfs >= PRIVATE_AUDIO_MINIMUM_MEANINGFUL_STEM_RMS_DBFS
      && layer.rmsDbfs >= relativeFloor);

  return {
    layers: included,
    policy: {
      version: PRIVATE_AUDIO_MEANINGFUL_ROLE_POLICY_VERSION,
      absoluteMinimumRmsDbfs: PRIVATE_AUDIO_MINIMUM_MEANINGFUL_STEM_RMS_DBFS,
      maximumBelowStrongestRmsDb:
        PRIVATE_AUDIO_MAXIMUM_MEANINGFUL_STEM_RMS_DROP_DB,
      strongestRmsDbfs: rounded(strongestRmsDbfs, 3),
      includedRoles: included.map((layer) => layer.role),
    },
  };
}

export function analyzeProgressiveMixes(
  signals: readonly StereoSignal[],
): ProgressiveMixAnalysis[] {
  if (signals.length === 0) return [];
  const frameCount = signals[0].left.length;
  if (signals.some((signal) =>
    signal.left.length !== frameCount || signal.right.length !== frameCount)) {
    throw new Error("Every progressive stem must share an exact timeline.");
  }
  const sumLeft = new Float32Array(frameCount);
  const sumRight = new Float32Array(frameCount);
  const analyses: ProgressiveMixAnalysis[] = [];
  for (let stemIndex = 0; stemIndex < signals.length; stemIndex += 1) {
    const signal = signals[stemIndex];
    const playbackGain = 1 / Math.sqrt(stemIndex + 1);
    let peak = 0;
    let sumSquares = 0;
    for (let frame = 0; frame < frameCount; frame += 1) {
      sumLeft[frame] += signal.left[frame];
      sumRight[frame] += signal.right[frame];
      const left = sumLeft[frame] * playbackGain;
      const right = sumRight[frame] * playbackGain;
      peak = Math.max(peak, Math.abs(left), Math.abs(right));
      sumSquares += left * left + right * right;
    }
    const rms = Math.sqrt(sumSquares / Math.max(1, frameCount * 2));
    analyses.push({
      revealedStems: stemIndex + 1,
      peak,
      peakDbfs: linearToDb(peak),
      rms,
      rmsDbfs: linearToDb(rms),
    });
  }
  return analyses;
}

export function applyCommonPrefixLimiter(
  signals: readonly StereoSignal[],
  ceilingDbfs = PRIVATE_AUDIO_LIMITER_CEILING_DBFS,
) {
  const unscaled = analyzeProgressiveMixes(signals);
  const maximumPeak = Math.max(...unscaled.map((analysis) => analysis.peak));
  if (!Number.isFinite(maximumPeak) || maximumPeak <= 0) {
    throw new Error("The separated arrangement is silent or invalid.");
  }
  const commonGain = Math.min(1, dbToLinear(ceilingDbfs) / maximumPeak);
  for (const signal of signals) {
    for (let frame = 0; frame < signal.left.length; frame += 1) {
      signal.left[frame] *= commonGain;
      signal.right[frame] *= commonGain;
    }
  }
  return {
    commonGain,
    progressiveMixes: analyzeProgressiveMixes(signals),
  };
}

export function removeDcOffsetAndFade(
  signal: StereoSignal,
  sampleRate = PRIVATE_AUDIO_SAMPLE_RATE,
  fadeMilliseconds = 10,
) {
  const analysis = analyzeStereoSignal(signal);
  const fadeFrames = Math.min(
    Math.floor((sampleRate * fadeMilliseconds) / 1_000),
    Math.floor(signal.left.length / 2),
  );
  for (let frame = 0; frame < signal.left.length; frame += 1) {
    const edgeGain = frame < fadeFrames
      ? frame / Math.max(1, fadeFrames)
      : frame >= signal.left.length - fadeFrames
        ? (signal.left.length - 1 - frame) / Math.max(1, fadeFrames)
        : 1;
    signal.left[frame] = (signal.left[frame] - analysis.dcOffset) * edgeGain;
    signal.right[frame] = (signal.right[frame] - analysis.dcOffset) * edgeGain;
  }
}

export function calculateReconstructionQuality(
  source: StereoSignal,
  stems: readonly StereoSignal[],
) {
  if (stems.length === 0) throw new Error("At least one separated stem is required.");
  const frameCount = source.left.length;
  if (
    source.right.length !== frameCount ||
    stems.some((stem) => stem.left.length !== frameCount || stem.right.length !== frameCount)
  ) {
    throw new Error("Source and separated stems must share an exact timeline.");
  }
  let dot = 0;
  let sourceSquares = 0;
  let reconstructionSquares = 0;
  let errorSquares = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let reconstructedLeft = 0;
    let reconstructedRight = 0;
    for (const stem of stems) {
      reconstructedLeft += stem.left[frame];
      reconstructedRight += stem.right[frame];
    }
    const sourceLeft = source.left[frame];
    const sourceRight = source.right[frame];
    dot += sourceLeft * reconstructedLeft + sourceRight * reconstructedRight;
    sourceSquares += sourceLeft * sourceLeft + sourceRight * sourceRight;
    reconstructionSquares +=
      reconstructedLeft * reconstructedLeft + reconstructedRight * reconstructedRight;
    const leftError = sourceLeft - reconstructedLeft;
    const rightError = sourceRight - reconstructedRight;
    errorSquares += leftError * leftError + rightError * rightError;
  }
  const correlation = dot /
    Math.max(Number.EPSILON, Math.sqrt(sourceSquares * reconstructionSquares));
  const relativeErrorDb = 10 * Math.log10(
    Math.max(Number.EPSILON, errorSquares) /
      Math.max(Number.EPSILON, sourceSquares),
  );
  return { correlation, relativeErrorDb };
}

const writeSignedPcm24Le = (buffer: Buffer, offset: number, value: number) => {
  const signed = clamp(Math.round(value), PCM_24_MIN, PCM_24_MAX);
  const unsigned = signed < 0 ? signed + 0x1_00_00_00 : signed;
  buffer[offset] = unsigned & 0xff;
  buffer[offset + 1] = (unsigned >>> 8) & 0xff;
  buffer[offset + 2] = (unsigned >>> 16) & 0xff;
};

export function encodeStereoPcm24Wav(
  signal: StereoSignal,
  options: { sampleRate?: number } = {},
): Buffer {
  if (signal.left.length !== signal.right.length) {
    throw new Error("Stereo channels must contain the same number of frames.");
  }
  const sampleRate = options.sampleRate ?? PRIVATE_AUDIO_SAMPLE_RATE;
  const bytesPerSample = PRIVATE_AUDIO_BITS_PER_SAMPLE / 8;
  const blockAlign = PRIVATE_AUDIO_CHANNELS * bytesPerSample;
  const dataBytes = signal.left.length * blockAlign;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(PRIVATE_AUDIO_CHANNELS, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * blockAlign, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(PRIVATE_AUDIO_BITS_PER_SAMPLE, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  const leastSignificantBit = 1 / PCM_24_MAX;
  for (let frame = 0; frame < signal.left.length; frame += 1) {
    const channels = [signal.left[frame], signal.right[frame]];
    for (let channel = 0; channel < PRIVATE_AUDIO_CHANNELS; channel += 1) {
      const sample = clamp(channels[channel], -1, 1 - leastSignificantBit);
      writeSignedPcm24Le(
        wav,
        44 + frame * blockAlign + channel * bytesPerSample,
        sample * PCM_24_MAX,
      );
    }
  }
  return wav;
}

export function parsePcmWavHeader(wav: Buffer): PcmWavHeader {
  if (wav.length < 44) throw new Error("WAV data is shorter than the PCM header.");
  const channels = wav.readUInt16LE(22);
  const sampleRate = wav.readUInt32LE(24);
  const bitsPerSample = wav.readUInt16LE(34);
  const dataBytes = wav.readUInt32LE(40);
  const blockAlign = wav.readUInt16LE(32);
  const frameCount = dataBytes / blockAlign;
  return {
    riff: wav.toString("ascii", 0, 4),
    wave: wav.toString("ascii", 8, 12),
    audioFormat: wav.readUInt16LE(20),
    channels,
    sampleRate,
    byteRate: wav.readUInt32LE(28),
    blockAlign,
    bitsPerSample,
    dataBytes,
    frameCount,
    durationSeconds: frameCount / sampleRate,
  };
}

export function createStereoWaveformPeaks(signal: StereoSignal, buckets = 120) {
  const peaks: number[] = [];
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = Math.floor((bucket * signal.left.length) / buckets);
    const end = Math.floor(((bucket + 1) * signal.left.length) / buckets);
    let peak = 0;
    for (let frame = start; frame < end; frame += 1) {
      const left = signal.left[frame];
      const right = signal.right[frame];
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        throw new Error(`Non-finite audio sample at frame ${frame}.`);
      }
      // The PCM encoder clips samples to its representable range. Keep the
      // visualization in that same normalized range without rescaling the
      // waveform or concealing non-finite separator output.
      peak = Math.max(peak, Math.min(1, Math.abs(left)), Math.min(1, Math.abs(right)));
    }
    peaks.push(Number(peak.toFixed(5)));
  }
  return peaks;
}

const manifestAnalysis = (analysis: SignalAnalysis) => ({
  peakDbfs: rounded(analysis.peakDbfs, 3),
  rmsDbfs: rounded(analysis.rmsDbfs, 3),
  dcOffset: rounded(analysis.dcOffset, 8),
  crestFactor: rounded(analysis.crestFactor, 4),
  stereoDifferenceRms: rounded(analysis.stereoDifferenceRms, 6),
});

const manifestProgressiveMix = (
  analysis: ProgressiveMixAnalysis,
): ProgressiveMixAnalysis => ({
  revealedStems: analysis.revealedStems,
  peak: rounded(analysis.peak, 7),
  peakDbfs: rounded(analysis.peakDbfs, 3),
  rms: rounded(analysis.rms, 7),
  rmsDbfs: rounded(analysis.rmsDbfs, 3),
});

const readSourceMap = async (sourceRoot: string): Promise<SourceMapFile> => {
  const mapPath = path.join(sourceRoot, "sources.json");
  if (!(await fileExists(mapPath))) return { version: 1, songs: {} };
  const raw = sourceMapSchema.parse(JSON.parse(await readFile(mapPath, "utf8")));
  const knownSlugs = new Set<string>(PRIVATE_LIBRARY_SONGS.map((song) => song.slug));
  const unknown = Object.keys(raw.songs).filter((slug) => !knownSlugs.has(slug));
  if (unknown.length > 0) {
    throw new Error(`sources.json contains unknown song slugs: ${unknown.join(", ")}.`);
  }
  return raw as SourceMapFile;
};

const safeSourcePath = (sourceRoot: string, relativePath: string) => {
  if (path.isAbsolute(relativePath)) {
    throw new Error("Source-map file paths must be relative to the source root.");
  }
  const resolvedRoot = path.resolve(sourceRoot);
  const resolved = path.resolve(resolvedRoot, relativePath);
  if (!resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Source path escapes the configured source root: ${relativePath}.`);
  }
  return resolved;
};

const resolveSourceEntry = async (
  sourceRoot: string,
  sourceMap: SourceMapFile,
  slug: TrackSlug,
  audioTools: AudioToolchain,
  durationSeconds: number,
): Promise<SourceEntry> => {
  const configured = sourceMap.songs[slug];
  let displayPath: string;
  let filePath: string;
  let excerptStartSeconds = configured?.startSeconds ?? 0;
  if (configured) {
    displayPath = configured.file.replaceAll("\\", "/");
    filePath = safeSourcePath(sourceRoot, configured.file);
  } else {
    const matches = (
      await Promise.all(
        PRIVATE_AUDIO_SOURCE_EXTENSIONS.map(async (extension) => {
          const candidate = path.join(sourceRoot, `${slug}${extension}`);
          return (await fileExists(candidate)) ? candidate : null;
        }),
      )
    ).filter((candidate): candidate is string => Boolean(candidate));
    if (matches.length === 0) {
      throw new Error(
        `Missing source recording for ${slug}. Add ${path.join(sourceRoot, `${slug}.wav`)} or configure it in sources.json. No synthesized fallback will be used.`,
      );
    }
    if (matches.length > 1) {
      throw new Error(
        `Multiple source recordings match ${slug}; select one explicitly in sources.json.`,
      );
    }
    filePath = matches[0];
    displayPath = path.basename(filePath);
  }
  const fileStats = await stat(filePath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Configured source recording does not exist: ${filePath}.`);
    }
    throw error;
  });
  if (!fileStats.isFile() || fileStats.size <= 0) {
    throw new Error(`Source recording is empty or not a file: ${filePath}.`);
  }
  const sourceDuration = await audioTools.probeDuration(filePath);
  if (sourceDuration + 0.01 < excerptStartSeconds + durationSeconds) {
    throw new Error(
      `${displayPath} is ${sourceDuration.toFixed(3)} seconds long, shorter than the requested ${excerptStartSeconds.toFixed(3)}–${(excerptStartSeconds + durationSeconds).toFixed(3)} second excerpt.`,
    );
  }
  if (!Number.isFinite(excerptStartSeconds) || excerptStartSeconds < 0) {
    excerptStartSeconds = 0;
  }
  return {
    filePath,
    displayPath,
    excerptStartSeconds,
    sha256: await sha256File(filePath),
    bytes: fileStats.size,
    durationSeconds: sourceDuration,
  };
};

const cloneSignal = (signal: StereoSignal): StereoSignal => ({
  left: new Float32Array(signal.left),
  right: new Float32Array(signal.right),
});

const buildArrangement = async (input: {
  song: PrivateAudioArrangementDefinition;
  source: SourceEntry;
  durationSeconds: number;
  stagingRoot: string;
  workRoot: string;
  audioTools: AudioToolchain;
  separator: StemSeparator;
  contextSeconds: number;
}): Promise<PrivateArrangementManifest> => {
  const {
    song,
    source,
    durationSeconds,
    stagingRoot,
    workRoot,
    audioTools,
    separator,
    contextSeconds,
  } = input;
  if (song.stems.length !== SEPARATION_ROLES.length) {
    throw new Error(
      `${song.slug} defines ${song.stems.length} layers; the selected separator requires ${SEPARATION_ROLES.length}.`,
    );
  }
  const songWorkDirectory = path.join(workRoot, song.slug);
  await mkdir(songWorkDirectory, { recursive: true });
  const excerptPath = path.join(songWorkDirectory, "excerpt.wav");
  const decodeStartSeconds = Math.max(0, source.excerptStartSeconds - contextSeconds);
  const leftContextSeconds = source.excerptStartSeconds - decodeStartSeconds;
  const workingDurationSeconds = leftContextSeconds + durationSeconds + contextSeconds;
  await audioTools.extractExcerpt({
    sourcePath: source.filePath,
    destinationPath: excerptPath,
    startSeconds: decodeStartSeconds,
    durationSeconds: workingDurationSeconds,
  });
  const sourceSignal = await audioTools.decodeStereoFloat({
    filePath: excerptPath,
    durationSeconds,
    startSeconds: leftContextSeconds,
  });
  const separated = await separator({
    excerptPath,
    workDirectory: songWorkDirectory,
    slug: song.slug,
  });
  const decoded = await Promise.all(
    SEPARATION_ROLES.map((role) =>
      audioTools.decodeStereoFloat({
        filePath: separated.stems[role],
        durationSeconds,
        startSeconds: leftContextSeconds,
      }),
    ),
  );
  const reconstruction = calculateReconstructionQuality(sourceSignal, decoded);
  if (!Number.isFinite(reconstruction.correlation) || reconstruction.correlation < 0.85) {
    throw new Error(
      `${song.slug} separation is not aligned with its source (correlation ${reconstruction.correlation.toFixed(4)}).`,
    );
  }

  const analyzedLayers = decoded.map((decodedSignal, index) => {
    const signal = cloneSignal(decodedSignal);
    removeDcOffsetAndFade(signal);
    const analysis = analyzeStereoSignal(signal);
    return {
      signal,
      role: SEPARATION_ROLES[index],
      metadata: song.stems[index],
      rmsDbfs: analysis.rmsDbfs,
    };
  });
  const {
    layers: playableLayers,
    policy: meaningfulRolePolicy,
  } = selectMeaningfulSeparatedLayers(analyzedLayers);
  if (playableLayers.length < 2) {
    throw new Error(
      `${song.slug} has only ${playableLayers.length} meaningful separated layer${playableLayers.length === 1 ? "" : "s"}; at least 2 are required.`,
    );
  }
  const signals = playableLayers.map((layer) => layer.signal);
  const { commonGain, progressiveMixes } = applyCommonPrefixLimiter(signals);
  const versionDirectory = `v${PRIVATE_AUDIO_GENERATOR_VERSION}`;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({
      generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
      sourceSha256: source.sha256,
      excerptStartFrame: Math.round(source.excerptStartSeconds * PRIVATE_AUDIO_SAMPLE_RATE),
      durationFrames: Math.round(durationSeconds * PRIVATE_AUDIO_SAMPLE_RATE),
      separation: separated.metadata,
      layerAvailabilityPolicy: {
        version: meaningfulRolePolicy.version,
        absoluteMinimumRmsDbfs: meaningfulRolePolicy.absoluteMinimumRmsDbfs,
        maximumBelowStrongestRmsDb:
          meaningfulRolePolicy.maximumBelowStrongestRmsDb,
        includedRoles: meaningfulRolePolicy.includedRoles,
      },
    }))
    .digest("hex")
    .slice(0, 16);
  const arrangementDirectory = path.join(
    stagingRoot,
    versionDirectory,
    song.slug,
    fingerprint,
  );
  await mkdir(arrangementDirectory, { recursive: true });

  const stems: PrivateStemManifest[] = [];
  for (const [index, layer] of playableLayers.entries()) {
    const { signal, role, metadata } = layer;
    if (!metadata) {
      throw new Error(`${song.slug} is missing metadata for its ${role} layer.`);
    }
    const slot = index + 1;
    const fileName = `${String(slot).padStart(2, "0")}-${safeFileSegment(metadata.instrument)}.wav`;
    const relativePath = path.posix.join(
      versionDirectory,
      song.slug,
      fingerprint,
      fileName,
    );
    const storageKey = path.posix.join("private", relativePath);
    const wav = encodeStereoPcm24Wav(signal);
    const header = parsePcmWavHeader(wav);
    await writeFile(path.join(arrangementDirectory, fileName), wav);
    const analysis = analyzeStereoSignal(signal);
    stems.push({
      slot,
      role,
      instrument: metadata.instrument,
      label: metadata.label,
      fileName,
      relativePath,
      storageKey,
      sha256: createHash("sha256").update(wav).digest("hex"),
      bytes: wav.length,
      sampleRate: header.sampleRate,
      channels: header.channels,
      bitsPerSample: header.bitsPerSample,
      frameCount: header.frameCount,
      durationSeconds: header.durationSeconds,
      ...manifestAnalysis(analysis),
      waveformPeaks: createStereoWaveformPeaks(signal),
    });
  }

  return {
    slug: song.slug,
    ...(song.title === undefined ? {} : { title: song.title }),
    ...(song.artist === undefined ? {} : { artist: song.artist }),
    ...(song.releaseYear === undefined ? {} : { releaseYear: song.releaseYear }),
    durationSeconds,
    commonMixGain: rounded(commonGain, 8),
    limiterCeilingDbfs: PRIVATE_AUDIO_LIMITER_CEILING_DBFS,
    progressiveMixes: progressiveMixes.map(manifestProgressiveMix),
    source: {
      fileName: path.basename(source.displayPath),
      sha256: source.sha256,
      bytes: source.bytes,
      excerptStartSeconds: source.excerptStartSeconds,
      excerptDurationSeconds: durationSeconds,
    },
    separation: separated.metadata,
    reconstruction: {
      correlation: rounded(reconstruction.correlation, 6),
      relativeErrorDb: rounded(reconstruction.relativeErrorDb, 3),
    },
    meaningfulRolePolicy,
    stems,
  };
};

const promoteStagedAssets = async (stagingRoot: string, outputRoot: string) => {
  const stagedFiles = (await findFilesRecursively(stagingRoot)).filter(
    (filePath) => path.extname(filePath).toLowerCase() === ".wav",
  );
  for (const stagedFile of stagedFiles) {
    const relative = path.relative(stagingRoot, stagedFile);
    const destination = path.join(outputRoot, relative);
    if (!(await fileExists(destination))) continue;
    const [existingHash, stagedHash] = await Promise.all([
      sha256File(destination),
      sha256File(stagedFile),
    ]);
    if (existingHash !== stagedHash) {
      throw new Error(
        `Refusing to overwrite immutable private audio asset ${destination}: existing SHA-256 ${existingHash} differs from separated ${stagedHash}. Bump the asset generator version before regenerating.`,
      );
    }
  }
  for (const stagedFile of stagedFiles) {
    const relative = path.relative(stagingRoot, stagedFile);
    const destination = path.join(outputRoot, relative);
    if (await fileExists(destination)) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    await rename(stagedFile, destination);
  }
};

const writeManifestAtomically = async (
  outputRoot: string,
  manifest: PrivateAudioManifest,
) => {
  const destination = path.join(outputRoot, "manifest.json");
  const temporary = path.join(
    outputRoot,
    `.manifest-${process.pid}-${Date.now()}.tmp`,
  );
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(temporary, serialized, "utf8");
  try {
    await rename(temporary, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" &&
        (error as NodeJS.ErrnoException).code !== "EPERM") {
      throw error;
    }
    await writeFile(destination, serialized, "utf8");
    await rm(temporary, { force: true });
  }
};

export function resolvePrivateAudioOutputRoot() {
  return path.resolve(process.cwd(), process.env.MEDIA_ROOT ?? "var/media", "private");
}

export function resolvePrivateAudioSourceRoot() {
  return path.resolve(
    process.cwd(),
    process.env.PRIVATE_LIBRARY_SOURCE_ROOT ?? "var/source-audio/private",
  );
}

/**
 * Separates exactly one preflighted local source and atomically promotes its
 * immutable WAV assets. This lower-level entry point deliberately does not
 * rewrite the aggregate manifest, so bulk callers can checkpoint each track
 * and resume safely after an interruption.
 */
export async function generatePrivateAudioArrangement(
  outputRoot: string,
  options: {
    song: PrivateAudioArrangementDefinition;
    source: SourceEntry;
    durationSeconds?: number;
    audioTools?: AudioToolchain;
    separator?: StemSeparator;
    contextSeconds?: number;
  },
): Promise<PrivateArrangementManifest> {
  const durationSeconds = options.durationSeconds ?? PRIVATE_AUDIO_DURATION_SECONDS;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("The excerpt duration must be a positive number.");
  }
  const contextSeconds = options.contextSeconds ?? 4;
  if (!Number.isFinite(contextSeconds) || contextSeconds < 0 || contextSeconds > 10) {
    throw new Error("The separation context must be between 0 and 10 seconds.");
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(options.song.slug)) {
    throw new Error("Private audio arrangement slugs must be lowercase path-safe identifiers.");
  }
  if (options.song.stems.length !== SEPARATION_ROLES.length) {
    throw new Error(
      `The selected separator requires exactly ${SEPARATION_ROLES.length} ordered layer definitions.`,
    );
  }
  if (
    !Number.isFinite(options.source.excerptStartSeconds)
    || options.source.excerptStartSeconds < 0
    || options.source.durationSeconds + 0.01
      < options.source.excerptStartSeconds + durationSeconds
  ) {
    throw new Error("The selected source does not contain the complete requested excerpt.");
  }

  const resolvedOutputRoot = path.resolve(outputRoot);
  await mkdir(resolvedOutputRoot, { recursive: true });
  const stagingRoot = await mkdtemp(
    path.join(resolvedOutputRoot, ".separation-staging-"),
  );
  const workRoot = await mkdtemp(path.join(os.tmpdir(), "musicue-separation-"));
  try {
    const arrangement = await buildArrangement({
      song: options.song,
      source: options.source,
      durationSeconds,
      stagingRoot,
      workRoot,
      audioTools: options.audioTools ?? createFfmpegAudioToolchain(),
      separator: options.separator ?? createDemucsSeparator({ contextSeconds }),
      contextSeconds,
    });
    await promoteStagedAssets(stagingRoot, resolvedOutputRoot);
    return arrangement;
  } finally {
    await Promise.all([
      rm(stagingRoot, { recursive: true, force: true }),
      rm(workRoot, { recursive: true, force: true }),
    ]);
  }
}

export async function generatePrivateAudioLibrary(
  outputRoot = resolvePrivateAudioOutputRoot(),
  options: {
    durationSeconds?: number;
    slugs?: readonly TrackSlug[];
    sourceRoot?: string;
    audioTools?: AudioToolchain;
    separator?: StemSeparator;
    contextSeconds?: number;
  } = {},
): Promise<PrivateAudioManifest> {
  const durationSeconds = options.durationSeconds ?? PRIVATE_AUDIO_DURATION_SECONDS;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("The excerpt duration must be a positive number.");
  }
  const sourceRoot = path.resolve(options.sourceRoot ?? resolvePrivateAudioSourceRoot());
  const audioTools = options.audioTools ?? createFfmpegAudioToolchain();
  const contextSeconds = options.contextSeconds ?? 4;
  if (!Number.isFinite(contextSeconds) || contextSeconds < 0 || contextSeconds > 10) {
    throw new Error("The separation context must be between 0 and 10 seconds.");
  }
  const separator = options.separator ?? createDemucsSeparator({ contextSeconds });
  const selected = options.slugs ? new Set(options.slugs) : null;
  const songs = PRIVATE_LIBRARY_SONGS.filter((song) => !selected || selected.has(song.slug));
  if (songs.length === 0) throw new Error("No private-library songs were selected.");

  const sourceMap = await readSourceMap(sourceRoot);
  const sourceEntries = new Map<TrackSlug, SourceEntry>();
  for (const song of songs) {
    sourceEntries.set(
      song.slug,
      await resolveSourceEntry(
        sourceRoot,
        sourceMap,
        song.slug,
        audioTools,
        durationSeconds,
      ),
    );
  }

  await mkdir(outputRoot, { recursive: true });
  const stagingRoot = await mkdtemp(path.join(outputRoot, ".separation-staging-"));
  const workRoot = await mkdtemp(path.join(os.tmpdir(), "musicue-separation-"));
  try {
    const arrangements: PrivateArrangementManifest[] = [];
    for (const song of songs) {
      const source = sourceEntries.get(song.slug);
      if (!source) throw new Error(`Missing preflight result for ${song.slug}.`);
      process.stdout.write(`Separating ${song.title} by ${song.artist}…\n`);
      arrangements.push(
        await buildArrangement({
          song,
          source,
          durationSeconds,
          stagingRoot,
          workRoot,
          audioTools,
          separator,
          contextSeconds,
        }),
      );
    }

    const manifest: PrivateAudioManifest = {
      generator: PRIVATE_AUDIO_GENERATOR,
      generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
      generatedAt: null,
      provenance: {
        visibility: "PRIVATE_PERSONAL_LIBRARY",
        sourceAudioUsed: true,
        separatedSourceAudio: true,
        description:
          "Aligned stems separated from operator-supplied local recordings; no guessed MIDI or synthesized fallback was used.",
      },
      format: {
        codec: "PCM",
        sampleRate: PRIVATE_AUDIO_SAMPLE_RATE,
        channels: PRIVATE_AUDIO_CHANNELS,
        bitsPerSample: PRIVATE_AUDIO_BITS_PER_SAMPLE,
        frameCount: Math.round(PRIVATE_AUDIO_SAMPLE_RATE * durationSeconds),
        durationSeconds,
      },
      arrangements,
    };
    await promoteStagedAssets(stagingRoot, outputRoot);
    await writeManifestAtomically(outputRoot, manifest);
    return manifest;
  } finally {
    await Promise.all([
      rm(stagingRoot, { recursive: true, force: true }),
      rm(workRoot, { recursive: true, force: true }),
    ]);
  }
}
