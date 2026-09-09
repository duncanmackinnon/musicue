import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import {
  privateLibraryInventorySchema,
  privateLibraryInventorySourceSchema,
  type PrivateLibraryInventoryEntry,
} from "@/lib/catalog/private-library-inventory";

export const SYMBOLIC_PILOT_DURATION_SECONDS = 24 as const;
export const SYMBOLIC_PILOT_SAMPLE_RATE = 44_100 as const;
export const SYMBOLIC_PILOT_FRAME_COUNT =
  SYMBOLIC_PILOT_DURATION_SECONDS * SYMBOLIC_PILOT_SAMPLE_RATE;

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const isoTimestampSchema = z.string().datetime({ offset: true });

export const symbolicPilotSettingsSchema = z.object({
  pipelineVersion: z.literal(1),
  durationSeconds: z.literal(SYMBOLIC_PILOT_DURATION_SECONDS),
  sampleRateHz: z.literal(SYMBOLIC_PILOT_SAMPLE_RATE),
  channels: z.literal(2),
  bitsPerSample: z.literal(16),
  model: z.enum(["small", "medium", "large"]),
  device: z.string().min(1).max(128),
}).strict();

export type SymbolicPilotSettings = z.infer<typeof symbolicPilotSettingsSchema>;

export const symbolicRunnerReceiptSchema = z.object({
  schema_version: z.literal(1),
  status: z.literal("complete"),
  created_at: isoTimestampSchema,
  input: z.object({
    path: z.string().min(1),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
  }).strict(),
  model: z.object({
    family: z.literal("MuScriptor"),
    variant: z.enum(["small", "medium", "large"]),
    repository: z.string().min(1),
    license: z.literal("CC-BY-NC-4.0"),
    weights_sha256: sha256Schema,
  }).strict(),
  device: z.object({
    requested: z.string().min(1),
    resolved: z.string().min(1),
    name: z.string().min(1),
    cuda_available: z.boolean(),
    cuda_runtime: z.string().min(1).nullable(),
  }).strict(),
  tools: z.object({
    runner: z.string().min(1),
    python: z.string().min(1),
    muscriptor: z.string().min(1),
    torch: z.string().min(1),
    huggingface_hub: z.string().min(1),
  }).strict(),
  output: z.object({
    path: z.literal("transcription.mid"),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    midi_format: z.literal(1),
    track_count: z.number().int().min(2).safe(),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  if (!path.isAbsolute(receipt.input.path)) {
    context.addIssue({
      code: "custom",
      path: ["input", "path"],
      message: "Runner receipt input path must be absolute.",
    });
  }
  if (receipt.model.repository !== `MuScriptor/muscriptor-${receipt.model.variant}`) {
    context.addIssue({
      code: "custom",
      path: ["model", "repository"],
      message: "Runner receipt repository must match the model variant.",
    });
  }
});

export const symbolicPilotManifestSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("COMPLETE"),
  youtubeVideoId: youtubeVideoIdSchema,
  inputFingerprint: sha256Schema,
  completedAt: isoTimestampSchema,
  source: privateLibraryInventorySourceSchema,
  excerpt: z.object({
    sha256: sha256Schema,
    bytes: z.number().int().positive().safe(),
    frameCount: z.literal(SYMBOLIC_PILOT_FRAME_COUNT),
  }).strict(),
  settings: symbolicPilotSettingsSchema,
  artifacts: z.object({
    midi: z.literal("transcription.mid"),
    runnerReceipt: z.literal("receipt.json"),
  }).strict(),
}).strict();

export type SymbolicPilotManifest = z.infer<typeof symbolicPilotManifestSchema>;

export type SymbolicPilotArguments = {
  help: boolean;
  videoId?: string;
  inventoryPath: string;
  outputRoot: string;
  model: SymbolicPilotSettings["model"];
  device: string;
  ffmpegCommand: string;
  runnerCommand?: string;
};

export function parseSymbolicPilotArguments(
  argumentsList: readonly string[],
): SymbolicPilotArguments {
  const parsed: SymbolicPilotArguments = {
    help: false,
    inventoryPath: "var/private-library/inventory.v1.json",
    outputRoot: "var/private-library/symbolic",
    model: symbolicPilotSettingsSchema.shape.model.parse(
      process.env.MUSICUE_TRANSCRIPTION_MODEL?.trim() || "small",
    ),
    device: process.env.MUSICUE_TRANSCRIPTION_DEVICE?.trim() || "cuda",
    ffmpegCommand: process.env.FFMPEG_PATH?.trim() || "ffmpeg",
    runnerCommand: process.env.MUSICUE_SYMBOLIC_RUNNER_COMMAND?.trim() || undefined,
  };
  const valueFlags = new Set([
    "--video-id",
    "--inventory",
    "--output-root",
    "--model",
    "--device",
    "--ffmpeg",
    "--runner-command",
  ]);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (!valueFlags.has(argument)) {
      throw new Error(`Unknown symbolic-pilot option: ${argument}`);
    }
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${argument} requires a value.`);
    }
    if (argument === "--video-id") {
      if (parsed.videoId) throw new Error("Pass exactly one --video-id.");
      parsed.videoId = youtubeVideoIdSchema.parse(value);
    } else if (argument === "--inventory") parsed.inventoryPath = value;
    else if (argument === "--output-root") parsed.outputRoot = value;
    else if (argument === "--model") {
      parsed.model = symbolicPilotSettingsSchema.shape.model.parse(value);
    } else if (argument === "--device") parsed.device = value;
    else if (argument === "--ffmpeg") parsed.ffmpegCommand = value;
    else parsed.runnerCommand = value;
    index += 1;
  }
  if (!parsed.help && !parsed.videoId) {
    throw new Error("Pass exactly one inventoried track with --video-id <11-character-id>.");
  }
  return parsed;
}

export function symbolicPilotInputFingerprint(input: {
  youtubeVideoId: string;
  sourceSha256: string;
  excerptStartSeconds: number;
  settings: SymbolicPilotSettings;
}): string {
  youtubeVideoIdSchema.parse(input.youtubeVideoId);
  sha256Schema.parse(input.sourceSha256);
  const settings = symbolicPilotSettingsSchema.parse(input.settings);
  return createHash("sha256")
    .update("musicue-symbolic-pilot-input-v1\0", "utf8")
    .update(JSON.stringify({
      youtubeVideoId: input.youtubeVideoId,
      sourceSha256: input.sourceSha256,
      excerptStartSeconds: input.excerptStartSeconds,
      settings,
    }), "utf8")
    .digest("hex");
}

export type ProcessInvocation = {
  command: string;
  args: readonly string[];
  cwd?: string;
};

export type ProcessResult = { stdout: string; stderr: string };

export type SymbolicPilotDependencies = {
  runProcess: (invocation: ProcessInvocation) => Promise<ProcessResult>;
};

export const runBoundedProcess: SymbolicPilotDependencies["runProcess"] =
  async (invocation) => new Promise((resolve, reject) => {
    const child = spawn(invocation.command, [...invocation.args], {
      cwd: invocation.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    const maximumOutputBytes = 4 * 1024 * 1024;
    const collect = (target: Buffer[], chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes <= maximumOutputBytes) target.push(chunk);
      else child.kill();
    };
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.once("error", (error) => {
      reject(new Error(`Unable to start ${invocation.command}.`, { cause: error }));
    });
    child.once("close", (code) => {
      const stdoutText = Buffer.concat(stdout).toString("utf8").trim();
      const stderrText = Buffer.concat(stderr).toString("utf8").trim();
      if (outputBytes > maximumOutputBytes) {
        reject(new Error(`${invocation.command} returned unexpectedly large output.`));
      } else if (code !== 0) {
        const error = new Error(
          `${invocation.command} exited with code ${code ?? "unknown"}${stderrText ? `: ${stderrText}` : "."}`,
        );
        Object.assign(error, { stderr: stderrText, stdout: stdoutText });
        reject(error);
      } else resolve({ stdout: stdoutText, stderr: stderrText });
    });
  });

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function safeInventorySourcePath(sourceRoot: string, relativePath: string): string {
  const root = path.resolve(sourceRoot);
  const resolved = path.resolve(root, ...relativePath.split("/"));
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Source path escapes the inventory root: ${relativePath}`);
  }
  return resolved;
}

export function buildFfmpegExcerptInvocation(input: {
  command: string;
  sourcePath: string;
  outputPath: string;
  excerptStartSeconds: number;
}): ProcessInvocation {
  const start = input.excerptStartSeconds.toFixed(6);
  return {
    command: input.command,
    args: [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
      "-i", input.sourcePath,
      "-map", "0:a:0", "-vn",
      "-af", `atrim=start=${start}:duration=24,asetpts=N/SR/TB,aresample=44100:async=0:first_pts=0,apad=whole_len=${SYMBOLIC_PILOT_FRAME_COUNT},atrim=end_sample=${SYMBOLIC_PILOT_FRAME_COUNT}`,
      "-ar", String(SYMBOLIC_PILOT_SAMPLE_RATE),
      "-ac", "2",
      "-c:a", "pcm_s16le",
      "-map_metadata", "-1",
      input.outputPath,
    ],
  };
}

export function buildSymbolicRunnerInvocation(input: {
  projectRoot: string;
  inputPath: string;
  outputPath: string;
  model: SymbolicPilotSettings["model"];
  device: string;
  runnerCommand?: string;
}): ProcessInvocation {
  if (input.runnerCommand) {
    return {
      command: input.runnerCommand,
      args: [
        input.inputPath,
        input.outputPath,
        "--model", input.model,
        "--device", input.device,
      ],
      cwd: input.projectRoot,
    };
  }
  return {
    command: "powershell.exe",
    args: [
      "-NoProfile", "-ExecutionPolicy", "Bypass",
      "-File", path.join(input.projectRoot, "tools", "symbolic-recreation", "run.ps1"),
      "-InputAudio", input.inputPath,
      "-OutputDirectory", input.outputPath,
      "-Model", input.model,
      "-Device", input.device,
    ],
    cwd: input.projectRoot,
  };
}

function inspectExactExcerptWav(payload: Buffer): void {
  if (payload.length < 44 || payload.toString("ascii", 0, 4) !== "RIFF"
    || payload.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("ffmpeg did not create a valid RIFF/WAVE excerpt.");
  }
  let cursor = 12;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let blockAlign: number | undefined;
  let bitsPerSample: number | undefined;
  let dataBytes: number | undefined;
  while (cursor + 8 <= payload.length) {
    const chunkId = payload.toString("ascii", cursor, cursor + 4);
    const chunkBytes = payload.readUInt32LE(cursor + 4);
    const start = cursor + 8;
    if (start + chunkBytes > payload.length) break;
    if (chunkId === "fmt " && chunkBytes >= 16) {
      if (payload.readUInt16LE(start) !== 1) {
        throw new Error("The extracted WAV must use uncompressed PCM.");
      }
      channels = payload.readUInt16LE(start + 2);
      sampleRate = payload.readUInt32LE(start + 4);
      blockAlign = payload.readUInt16LE(start + 12);
      bitsPerSample = payload.readUInt16LE(start + 14);
    } else if (chunkId === "data") dataBytes = chunkBytes;
    cursor = start + chunkBytes + (chunkBytes % 2);
  }
  const frameCount = dataBytes !== undefined && blockAlign ? dataBytes / blockAlign : NaN;
  if (
    channels !== 2 || sampleRate !== SYMBOLIC_PILOT_SAMPLE_RATE
    || bitsPerSample !== 16 || blockAlign !== 4
    || frameCount !== SYMBOLIC_PILOT_FRAME_COUNT
  ) {
    throw new Error(
      `ffmpeg excerpt must be exactly 24s, 44.1 kHz, stereo PCM16; found ${String(frameCount)} frames.`,
    );
  }
}

function inspectMidi(payload: Buffer): { format: number; trackCount: number } {
  if (payload.length < 14 || payload.toString("ascii", 0, 4) !== "MThd") {
    throw new Error("The symbolic runner returned an invalid MIDI header.");
  }
  const headerLength = payload.readUInt32BE(4);
  const format = payload.readUInt16BE(8);
  const trackCount = payload.readUInt16BE(10);
  if (headerLength < 6 || format !== 1 || trackCount < 2) {
    throw new Error("The symbolic runner must return a type-1 multi-track MIDI.");
  }
  let cursor = 8 + headerLength;
  for (let index = 0; index < trackCount; index += 1) {
    if (cursor + 8 > payload.length || payload.toString("ascii", cursor, cursor + 4) !== "MTrk") {
      throw new Error("The symbolic runner returned a malformed MIDI track.");
    }
    cursor += 8 + payload.readUInt32BE(cursor + 4);
    if (cursor > payload.length) throw new Error("The symbolic runner returned a truncated MIDI track.");
  }
  if (cursor !== payload.length) throw new Error("The symbolic runner returned trailing MIDI data.");
  return { format, trackCount };
}

async function readJson(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Could not parse ${filePath}.`, { cause: error });
  }
}

async function validateCompletedPilot(
  destination: string,
  expected: {
    videoId: string;
    inputFingerprint: string;
    source: PrivateLibraryInventoryEntry["source"];
    settings: SymbolicPilotSettings;
  },
): Promise<SymbolicPilotManifest> {
  const manifest = symbolicPilotManifestSchema.parse(
    await readJson(path.join(destination, "orchestration.json")),
  );
  const receipt = symbolicRunnerReceiptSchema.parse(
    await readJson(path.join(destination, "receipt.json")),
  );
  if (
    manifest.youtubeVideoId !== expected.videoId
    || manifest.inputFingerprint !== expected.inputFingerprint
    || JSON.stringify(manifest.source) !== JSON.stringify(expected.source)
    || JSON.stringify(manifest.settings) !== JSON.stringify(expected.settings)
    || receipt.input.sha256 !== manifest.excerpt.sha256
    || receipt.input.bytes !== manifest.excerpt.bytes
    || receipt.model.variant !== expected.settings.model
    || receipt.device.requested !== expected.settings.device
  ) {
    throw new Error("Existing symbolic output does not match the current source, excerpt, or settings.");
  }
  const midiPath = path.join(destination, "transcription.mid");
  const midi = await readFile(midiPath);
  const facts = inspectMidi(midi);
  if (
    midi.length !== receipt.output.bytes
    || createHash("sha256").update(midi).digest("hex") !== receipt.output.sha256
    || facts.format !== receipt.output.midi_format
    || facts.trackCount !== receipt.output.track_count
  ) {
    throw new Error("Existing symbolic MIDI no longer matches its runner receipt.");
  }
  return manifest;
}

function missingModelAccessError(error: unknown, model: string): Error | null {
  const message = error instanceof Error ? error.message : String(error);
  if (!/(?:HF_TOKEN|Hugging Face|huggingface|gated|401|403|access.*model)/iu.test(message)) {
    return null;
  }
  return new Error(
    `MuScriptor model access is not ready. Open https://huggingface.co/MuScriptor/muscriptor-${model}, sign in, accept the model terms, then run \"pnpm symbolic:auth\" (or set HF_TOKEN to a read token) and rerun this command. No output was promoted.`,
    { cause: error },
  );
}

export type RunSymbolicPilotOptions = SymbolicPilotArguments & {
  projectRoot?: string;
};

export async function runSymbolicPilot(
  options: RunSymbolicPilotOptions,
  dependencies: SymbolicPilotDependencies = { runProcess: runBoundedProcess },
): Promise<{ status: "created" | "resumed"; destination: string; manifest: SymbolicPilotManifest }> {
  if (!options.videoId) throw new Error("A video ID is required.");
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const inventoryPath = path.resolve(projectRoot, options.inventoryPath);
  const inventory = privateLibraryInventorySchema.parse(await readJson(inventoryPath));
  const entry = inventory.entries.find((candidate) => candidate.youtubeVideoId === options.videoId);
  if (!entry) throw new Error(`Video ID ${options.videoId} is not in the strict inventory.`);
  const sourceRoot = path.resolve(projectRoot, ...inventory.sourceRoot.split("/"));
  const sourcePath = safeInventorySourcePath(sourceRoot, entry.source.relativePath);
  const sourceFacts = await stat(sourcePath);
  if (sourceFacts.size !== entry.source.bytes || await sha256File(sourcePath) !== entry.source.sha256) {
    throw new Error("Source audio changed after inventory; rerun pnpm library:inventory first.");
  }
  const settings = symbolicPilotSettingsSchema.parse({
    pipelineVersion: 1,
    durationSeconds: SYMBOLIC_PILOT_DURATION_SECONDS,
    sampleRateHz: SYMBOLIC_PILOT_SAMPLE_RATE,
    channels: 2,
    bitsPerSample: 16,
    model: options.model,
    device: options.device,
  });
  const inputFingerprint = symbolicPilotInputFingerprint({
    youtubeVideoId: entry.youtubeVideoId,
    sourceSha256: entry.source.sha256,
    excerptStartSeconds: entry.source.excerptStartSeconds,
    settings,
  });
  const outputRoot = path.resolve(projectRoot, options.outputRoot);
  const destination = path.join(outputRoot, entry.youtubeVideoId);
  try {
    const manifest = await validateCompletedPilot(destination, {
      videoId: entry.youtubeVideoId,
      inputFingerprint,
      source: entry.source,
      settings,
    });
    return { status: "resumed", destination, manifest };
  } catch (error) {
    const destinationExists = await stat(destination).then(() => true, () => false);
    if (destinationExists) throw error;
  }

  await mkdir(outputRoot, { recursive: true });
  const workRoot = path.join(outputRoot, `.${entry.youtubeVideoId}.staging-${process.pid}-${randomUUID()}`);
  const excerptPath = path.join(workRoot, "excerpt.wav");
  const runnerOutput = path.join(workRoot, "result");
  await mkdir(workRoot, { recursive: false });
  try {
    await dependencies.runProcess(buildFfmpegExcerptInvocation({
      command: options.ffmpegCommand,
      sourcePath,
      outputPath: excerptPath,
      excerptStartSeconds: entry.source.excerptStartSeconds,
    }));
    const excerpt = await readFile(excerptPath);
    inspectExactExcerptWav(excerpt);
    const excerptSha256 = createHash("sha256").update(excerpt).digest("hex");
    try {
      await dependencies.runProcess(buildSymbolicRunnerInvocation({
        projectRoot,
        inputPath: excerptPath,
        outputPath: runnerOutput,
        model: settings.model,
        device: settings.device,
        runnerCommand: options.runnerCommand,
      }));
    } catch (error) {
      throw missingModelAccessError(error, settings.model) ?? error;
    }
    const receipt = symbolicRunnerReceiptSchema.parse(
      await readJson(path.join(runnerOutput, "receipt.json")),
    );
    const midi = await readFile(path.join(runnerOutput, "transcription.mid"));
    const midiFacts = inspectMidi(midi);
    if (
      receipt.input.sha256 !== excerptSha256
      || receipt.input.bytes !== excerpt.length
      || receipt.model.variant !== settings.model
      || receipt.device.requested !== settings.device
      || receipt.output.bytes !== midi.length
      || receipt.output.sha256 !== createHash("sha256").update(midi).digest("hex")
      || receipt.output.midi_format !== midiFacts.format
      || receipt.output.track_count !== midiFacts.trackCount
    ) {
      throw new Error("Symbolic runner receipt does not match the bound excerpt, settings, or MIDI.");
    }
    const manifest = symbolicPilotManifestSchema.parse({
      schemaVersion: 1,
      status: "COMPLETE",
      youtubeVideoId: entry.youtubeVideoId,
      inputFingerprint,
      completedAt: new Date().toISOString(),
      source: entry.source,
      excerpt: {
        sha256: excerptSha256,
        bytes: excerpt.length,
        frameCount: SYMBOLIC_PILOT_FRAME_COUNT,
      },
      settings,
      artifacts: { midi: "transcription.mid", runnerReceipt: "receipt.json" },
    });
    await writeFile(
      path.join(runnerOutput, "orchestration.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await rename(runnerOutput, destination);
    return { status: "created", destination, manifest };
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
}

export function findExactInventoryEntry(
  entries: readonly PrivateLibraryInventoryEntry[],
  videoId: string,
): PrivateLibraryInventoryEntry | undefined {
  return entries.find((entry) => entry.youtubeVideoId === youtubeVideoIdSchema.parse(videoId));
}
