import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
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
} from "./private-library-inventory";
import {
  privateLibrarySeparationCheckpointSchema,
  type PrivateLibrarySeparationCheckpoint,
} from "./private-library-separation";
import {
  type ProcessInvocation,
  type ProcessResult,
  runBoundedProcess,
} from "./private-library-symbolic-pilot";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const isoTimestampSchema = z.string().datetime({ offset: true });
const sourceRoleSchema = z.enum(["drums", "bass", "other", "vocals"]);
const outputRoleSchema = z.enum(["drums", "bass", "accompaniment", "lead"]);

const outputRoleBySource = {
  drums: "drums",
  bass: "bass",
  other: "accompaniment",
  vocals: "lead",
} as const;

export const symbolicMultipassSettingsSchema = z.object({
  pipelineVersion: z.literal(1),
  durationSeconds: z.literal(24),
  sampleRateHz: z.literal(44_100),
  model: z.enum(["small", "medium", "large"]),
  device: z.string().min(1).max(128),
  dtype: z.enum(["float16", "float32", "bfloat16"]),
  beamSize: z.number().int().min(1).max(8),
  cfgCoef: z.number().finite().min(0.1).max(4),
}).strict();

export type SymbolicMultipassSettings = z.infer<
  typeof symbolicMultipassSettingsSchema
>;

const multipassInputSchema = z.object({
  source_role: sourceRoleSchema,
  output_role: outputRoleSchema,
  path: z.string().min(1).refine((value) => path.isAbsolute(value), "path must be absolute"),
  bytes: z.number().int().positive().safe(),
  sha256: sha256Schema,
  instruments: z.array(z.string().min(1)).min(1),
  note_count: z.number().int().positive().safe(),
  decoded_instruments: z.array(z.string().min(1)).min(1),
}).strict().superRefine((input, context) => {
  if (input.output_role !== outputRoleBySource[input.source_role]) {
    context.addIssue({
      code: "custom",
      path: ["output_role"],
      message: "Output role does not match source role.",
    });
  }
  const allowed = new Set(input.instruments);
  if (input.decoded_instruments.some((instrument) => !allowed.has(instrument))) {
    context.addIssue({
      code: "custom",
      path: ["decoded_instruments"],
      message: "Decoded instrument escaped its role allowlist.",
    });
  }
});

export const multipassRunnerReceiptSchema = z.object({
  schema_version: z.literal(1),
  strategy: z.literal("SOURCE_ASSISTED_MULTIPASS"),
  status: z.literal("complete"),
  created_at: isoTimestampSchema,
  inputs: z.array(multipassInputSchema).min(2).max(4),
  tempo_reference_role: sourceRoleSchema,
  decoding: z.object({
    beam_size: z.number().int().min(1).max(8),
    cfg_coef: z.number().finite().min(0.1).max(4),
    batch_size: z.literal(1),
    prelude_forcing: z.literal(true),
    sampling: z.literal(false),
    dtype: z.enum(["float16", "float32", "bfloat16"]),
    tempo_detection: z.literal("best-effort"),
    velocity_profile: z.literal("stem-rms-percentile-v1"),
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
    muscriptor: z.literal("0.3.0"),
    torch: z.string().min(1),
    huggingface_hub: z.string().min(1),
  }).strict(),
  output: z.object({
    path: z.literal("transcription.mid"),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    midi_format: z.literal(1),
    track_count: z.number().int().min(3).safe(),
    note_count: z.number().int().positive().safe(),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  const canonicalRoles = ["drums", "bass", "other", "vocals"] as const;
  const roles = receipt.inputs.map((input) => input.source_role);
  const expected = canonicalRoles.filter((role) => roles.includes(role));
  if (new Set(roles).size !== roles.length || roles.some((role, index) => role !== expected[index])) {
    context.addIssue({
      code: "custom",
      path: ["inputs"],
      message: "Multipass inputs must use unique canonical role order.",
    });
  }
  if (!roles.includes(receipt.tempo_reference_role)) {
    context.addIssue({
      code: "custom",
      path: ["tempo_reference_role"],
      message: "Tempo reference must name an input role.",
    });
  }
  if (receipt.model.repository !== `MuScriptor/muscriptor-${receipt.model.variant}`) {
    context.addIssue({
      code: "custom",
      path: ["model", "repository"],
      message: "Repository does not match model variant.",
    });
  }
  const totalNotes = receipt.inputs.reduce((sum, input) => sum + input.note_count, 0);
  if (receipt.output.note_count !== totalNotes) {
    context.addIssue({
      code: "custom",
      path: ["output", "note_count"],
      message: "Output note count must equal the role totals.",
    });
  }
});

export type MultipassRunnerReceipt = z.infer<typeof multipassRunnerReceiptSchema>;

export const renderReceiptSchema = z.object({
  schema_version: z.literal(1),
  status: z.literal("complete"),
  created_at: isoTimestampSchema,
  input: z.object({
    path: z.string().min(1),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    midi_format: z.literal(1),
    track_count: z.number().int().min(3).safe(),
    ticks_per_beat: z.number().int().positive().safe(),
  }).strict(),
  renderer: z.object({
    name: z.literal("MusiCue deterministic MIDI renderer"),
    version: z.string().min(1),
  }).strict(),
  fluidsynth: z.object({
    path: z.string().min(1), version: z.string().min(1), sha256: sha256Schema,
  }).strict(),
  soundfont: z.object({
    path: z.string().min(1), name: z.string().min(1), sha256: sha256Schema,
  }).strict(),
  audio: z.object({
    sample_rate: z.literal(44_100),
    channels: z.literal(2),
    bits_per_sample: z.literal(24),
    duration_seconds: z.literal(24),
    frames: z.literal(44_100 * 24),
    base_synth_gain: z.number().finite().positive(),
    shared_gain: z.number().finite().positive().max(1),
    target_peak: z.number().finite().positive().lt(1),
  }).strict(),
  classification: z.object({
    role_order: z.array(outputRoleSchema).min(2).max(4),
    tracks: z.array(z.object({
      index: z.number().int().nonnegative().safe(),
      name: z.string().min(1),
      note_count: z.number().int().positive().safe(),
      channels: z.array(z.number().int().min(0).max(15)),
      programs: z.array(z.number().int().min(0).max(127)),
      candidates: z.array(outputRoleSchema).min(1),
      assigned_role: outputRoleSchema,
      evidence: z.array(z.string().min(1)).min(1),
    }).strict()).min(1),
  }).strict(),
  manual_resolution: z.object({
    schema_version: z.literal(1),
    status: z.literal("approved"),
    reviewed_at: isoTimestampSchema,
    reviewed_by: z.string().trim().min(1).max(200),
    subject_sha256: sha256Schema,
    input_sha256: sha256Schema,
    runner_provenance_sha256: sha256Schema,
    classifier_sha256: sha256Schema,
    assignments: z.array(z.object({
      track_index: z.number().int().nonnegative().safe(),
      assigned_role: outputRoleSchema,
    }).strict()).min(1),
    resolution_sha256: sha256Schema,
  }).strict().optional(),
  outputs: z.array(z.object({
    ordinal: z.number().int().min(1).max(4),
    role: outputRoleSchema,
    label: z.string().min(1),
    path: z.string().regex(/^\d{2}-[a-z]+\.wav$/u),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    frames: z.literal(44_100 * 24),
    peak: z.number().finite().positive().lt(1),
    rms: z.number().finite().positive(),
  }).strict()).min(2).max(4),
}).strict().superRefine((receipt, context) => {
  if (receipt.outputs.length !== receipt.classification.role_order.length) {
    context.addIssue({
      code: "custom",
      path: ["outputs"],
      message: "Render outputs must match the classified role count.",
    });
  }
  receipt.outputs.forEach((output, index) => {
    if (
      output.ordinal !== index + 1
      || output.role !== receipt.classification.role_order[index]
    ) {
      context.addIssue({
        code: "custom",
        path: ["outputs", index],
        message: "Render output order does not match role order.",
      });
    }
  });
  if (receipt.manual_resolution) {
    if (receipt.manual_resolution.input_sha256 !== receipt.input.sha256) {
      context.addIssue({
        code: "custom",
        path: ["manual_resolution", "input_sha256"],
        message: "Manual resolution must bind the rendered MIDI input.",
      });
    }
    const tracks = new Map(receipt.classification.tracks.map((track) => [track.index, track]));
    const indexes = receipt.manual_resolution.assignments.map((assignment) => assignment.track_index);
    if (JSON.stringify(indexes) !== JSON.stringify([...new Set(indexes)].sort((a, b) => a - b))) {
      context.addIssue({
        code: "custom",
        path: ["manual_resolution", "assignments"],
        message: "Manual assignments must be sorted and unique.",
      });
    }
    receipt.manual_resolution.assignments.forEach((assignment, index) => {
      const track = tracks.get(assignment.track_index);
      if (
        track?.assigned_role !== assignment.assigned_role
        || !track.evidence.includes(
          `manual review selected ${assignment.assigned_role} from recorded candidates`,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["manual_resolution", "assignments", index],
          message: "Manual assignment must match its classified track and audit evidence.",
        });
      }
    });
  }
});

export const symbolicMultipassManifestSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("COMPLETE"),
  strategy: z.literal("SOURCE_ASSISTED_MULTIPASS"),
  youtubeVideoId: youtubeVideoIdSchema,
  inputFingerprint: sha256Schema,
  completedAt: isoTimestampSchema,
  source: privateLibraryInventorySourceSchema,
  separationCheckpoint: z.object({
    inputFingerprint: sha256Schema,
    completedAt: isoTimestampSchema,
    arrangementSlug: z.string().min(1),
    stemHashes: z.array(sha256Schema).min(2).max(4),
  }).strict(),
  settings: symbolicMultipassSettingsSchema,
  artifacts: z.object({
    midi: z.literal("transcription.mid"),
    runnerReceipt: z.literal("receipt.json"),
    renderDirectory: z.literal("rendered"),
    renderReceipt: z.literal("rendered/render-receipt.json"),
  }).strict(),
  review: z.object({
    required: z.literal(true),
    promoted: z.literal(false),
    reason: z.string().min(1),
  }).strict(),
}).strict();

export type SymbolicMultipassManifest = z.infer<
  typeof symbolicMultipassManifestSchema
>;

export type SymbolicMultipassArguments = {
  help: boolean;
  videoId?: string;
  inventoryPath: string;
  checkpointRoot: string;
  mediaRoot: string;
  outputRoot: string;
  settings: SymbolicMultipassSettings;
  runnerCommand?: string;
  rendererCommand?: string;
};

function numericEnvironment(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be numeric.`);
  return value;
}

export function parseSymbolicMultipassArguments(
  argumentsList: readonly string[],
): SymbolicMultipassArguments {
  const settings = symbolicMultipassSettingsSchema.parse({
    pipelineVersion: 1,
    durationSeconds: 24,
    sampleRateHz: 44_100,
    model: process.env.MUSICUE_TRANSCRIPTION_MODEL?.trim() || "small",
    device: process.env.MUSICUE_TRANSCRIPTION_DEVICE?.trim() || "cuda",
    dtype: process.env.MUSICUE_TRANSCRIPTION_DTYPE?.trim() || "float32",
    beamSize: numericEnvironment("MUSICUE_TRANSCRIPTION_BEAM_SIZE", 4),
    cfgCoef: numericEnvironment("MUSICUE_TRANSCRIPTION_CFG_COEF", 1),
  });
  const parsed: SymbolicMultipassArguments = {
    help: false,
    inventoryPath: "var/private-library/inventory.v1.json",
    checkpointRoot: "var/media/private/checkpoints",
    mediaRoot: "var/media",
    outputRoot: "var/private-library/recreations",
    settings,
    runnerCommand: process.env.MUSICUE_MULTIPASS_RUNNER_COMMAND?.trim() || undefined,
    rendererCommand: process.env.MUSICUE_SYMBOLIC_RENDERER_COMMAND?.trim() || undefined,
  };
  const values = new Set([
    "--video-id", "--inventory", "--checkpoint-root", "--media-root", "--output-root",
    "--model", "--device", "--dtype", "--beam-size", "--cfg-coef",
    "--runner-command", "--renderer-command",
  ]);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (!values.has(argument)) throw new Error(`Unknown recreation option: ${argument}`);
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
    if (argument === "--video-id") {
      if (parsed.videoId) throw new Error("Pass exactly one --video-id.");
      parsed.videoId = youtubeVideoIdSchema.parse(value);
    } else if (argument === "--inventory") parsed.inventoryPath = value;
    else if (argument === "--checkpoint-root") parsed.checkpointRoot = value;
    else if (argument === "--media-root") parsed.mediaRoot = value;
    else if (argument === "--output-root") parsed.outputRoot = value;
    else if (argument === "--runner-command") parsed.runnerCommand = value;
    else if (argument === "--renderer-command") parsed.rendererCommand = value;
    else {
      const updated = {
        ...parsed.settings,
        ...(argument === "--model" ? { model: value } : {}),
        ...(argument === "--device" ? { device: value } : {}),
        ...(argument === "--dtype" ? { dtype: value } : {}),
        ...(argument === "--beam-size" ? { beamSize: Number(value) } : {}),
        ...(argument === "--cfg-coef" ? { cfgCoef: Number(value) } : {}),
      };
      parsed.settings = symbolicMultipassSettingsSchema.parse(updated);
    }
    index += 1;
  }
  if (!parsed.help && !parsed.videoId) {
    throw new Error("Pass exactly one --video-id <11-character-id>.");
  }
  return parsed;
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function inspectPcmWavHeader(bytes: Uint8Array): {
  checksumSha256: string;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  frameCount: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(
    ...bytes.slice(offset, offset + length),
  );
  if (bytes.byteLength < 44 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WAVE") {
    throw new Error("Rendered role is not a RIFF/WAVE file.");
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataBytes = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;
    if (dataOffset + size > bytes.byteLength) {
      throw new Error("Rendered WAV chunk extends beyond the file.");
    }
    if (id === "fmt " && size >= 16) {
      audioFormat = view.getUint16(dataOffset, true);
      channels = view.getUint16(dataOffset + 2, true);
      sampleRate = view.getUint32(dataOffset + 4, true);
      bitsPerSample = view.getUint16(dataOffset + 14, true);
    } else if (id === "data") dataBytes = size;
    offset = dataOffset + size + (size % 2);
  }
  const bytesPerFrame = channels * (bitsPerSample / 8);
  if (
    audioFormat !== 1
    || !Number.isInteger(bytesPerFrame)
    || bytesPerFrame <= 0
    || dataBytes <= 0
    || dataBytes % bytesPerFrame !== 0
  ) {
    throw new Error("Rendered role is not a complete uncompressed PCM WAV.");
  }
  return {
    checksumSha256: createHash("sha256").update(bytes).digest("hex"),
    sampleRate,
    channels,
    bitsPerSample,
    frameCount: dataBytes / bytesPerFrame,
  };
}

export async function readSymbolicJson(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Could not parse ${path.relative(process.cwd(), filePath)}.`, { cause: error });
  }
}

async function findSeparationCheckpoint(input: {
  checkpointRoot: string;
  videoId: string;
  source: z.infer<typeof privateLibraryInventorySourceSchema>;
}): Promise<{ checkpoint: PrivateLibrarySeparationCheckpoint; filePath: string }> {
  const identity = createHash("sha256").update(input.videoId, "utf8").digest("hex").slice(0, 24);
  const directory = path.join(input.checkpointRoot, identity);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.toLowerCase().endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`No separated analysis checkpoint exists for ${input.videoId}.`);
    }
    throw error;
  }
  const matches: Array<{ checkpoint: PrivateLibrarySeparationCheckpoint; filePath: string }> = [];
  for (const name of names.sort()) {
    const filePath = path.join(directory, name);
    const parsed = privateLibrarySeparationCheckpointSchema.safeParse(await readSymbolicJson(filePath));
    if (!parsed.success || parsed.data.youtubeVideoId !== input.videoId) continue;
    if (
      parsed.data.source.sha256 === input.source.sha256
      && parsed.data.source.bytes === input.source.bytes
      && Math.abs(parsed.data.source.excerptStartSeconds - input.source.excerptStartSeconds) <= 1 / 44_100
    ) {
      matches.push({ checkpoint: parsed.data, filePath });
    }
  }
  matches.sort((left, right) => right.checkpoint.completedAt.localeCompare(left.checkpoint.completedAt));
  const selected = matches[0];
  if (!selected) throw new Error(`No current separated analysis checkpoint exists for ${input.videoId}.`);
  return selected;
}

function safeMediaPath(mediaRoot: string, storageKey: string): string {
  const segments = storageKey.replaceAll("\\", "/").split("/");
  if (
    segments.length < 4
    || segments[0] !== "private"
    || segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`Unsafe private media key: ${storageKey}`);
  }
  const privateRoot = path.resolve(mediaRoot, "private");
  const resolved = path.resolve(mediaRoot, ...segments);
  if (!resolved.startsWith(`${privateRoot}${path.sep}`)) {
    throw new Error(`Private media key escapes its root: ${storageKey}`);
  }
  return resolved;
}

export type VerifiedSymbolicStem = {
  role: z.infer<typeof sourceRoleSchema>;
  path: string;
  sha256: string;
  bytes: number;
};

async function verifyStemInputs(
  checkpoint: PrivateLibrarySeparationCheckpoint,
  mediaRoot: string,
): Promise<VerifiedSymbolicStem[]> {
  const stems = await Promise.all(checkpoint.arrangement.stems.map(async (stem) => {
    const filePath = safeMediaPath(mediaRoot, stem.storageKey);
    const facts = await stat(filePath);
    if (facts.size !== stem.bytes || await sha256File(filePath) !== stem.sha256) {
      throw new Error(`Separated analysis stem changed: ${stem.storageKey}`);
    }
    return {
      role: sourceRoleSchema.parse(stem.role),
      path: filePath,
      sha256: stem.sha256,
      bytes: stem.bytes,
    };
  }));
  return stems;
}

export type PreparedSymbolicMultipassSource = {
  projectRoot: string;
  source: z.infer<typeof privateLibraryInventorySourceSchema>;
  checkpoint: PrivateLibrarySeparationCheckpoint;
  stems: VerifiedSymbolicStem[];
};

export async function prepareSymbolicMultipassSource(input: {
  projectRoot?: string;
  videoId: string;
  inventoryPath: string;
  checkpointRoot: string;
  mediaRoot: string;
}): Promise<PreparedSymbolicMultipassSource> {
  const projectRoot = path.resolve(input.projectRoot ?? process.cwd());
  const inventory = privateLibraryInventorySchema.parse(
    await readSymbolicJson(path.resolve(projectRoot, input.inventoryPath)),
  );
  const entry = inventory.entries.find(
    (candidate) => candidate.youtubeVideoId === input.videoId,
  );
  if (!entry) throw new Error(`Video ID ${input.videoId} is not in the strict inventory.`);
  const { checkpoint } = await findSeparationCheckpoint({
    checkpointRoot: path.resolve(projectRoot, input.checkpointRoot),
    videoId: input.videoId,
    source: entry.source,
  });
  const stems = await verifyStemInputs(
    checkpoint,
    path.resolve(projectRoot, input.mediaRoot),
  );
  return { projectRoot, source: entry.source, checkpoint, stems };
}

export function symbolicMultipassInputFingerprint(input: {
  videoId: string;
  sourceSha256: string;
  checkpointFingerprint: string;
  stemHashes: readonly string[];
  settings: SymbolicMultipassSettings;
}): string {
  youtubeVideoIdSchema.parse(input.videoId);
  sha256Schema.parse(input.sourceSha256);
  sha256Schema.parse(input.checkpointFingerprint);
  input.stemHashes.forEach((hash) => sha256Schema.parse(hash));
  return createHash("sha256")
    .update("musicue-symbolic-multipass-v1\0", "utf8")
    .update(JSON.stringify(input), "utf8")
    .digest("hex");
}

export function buildMultipassRunnerInvocation(input: {
  projectRoot: string;
  outputPath: string;
  stems: readonly { role: string; path: string }[];
  settings: SymbolicMultipassSettings;
  runnerCommand?: string;
}): ProcessInvocation {
  const args = [
    input.outputPath,
    ...input.stems.flatMap((stem) => ["--stem", `${stem.role}=${stem.path}`]),
    "--model", input.settings.model,
    "--device", input.settings.device,
    "--dtype", input.settings.dtype,
    "--beam-size", String(input.settings.beamSize),
    "--cfg-coef", String(input.settings.cfgCoef),
  ];
  if (input.runnerCommand) {
    return { command: input.runnerCommand, args, cwd: input.projectRoot };
  }
  return {
    command: process.env.UV_PATH?.trim() || "uv",
    args: [
      "run", "--project", path.join(input.projectRoot, "tools", "symbolic-recreation"),
      "--python", "3.12", "musicue-transcribe-multipass", ...args,
    ],
    cwd: input.projectRoot,
  };
}

export function buildSymbolicRenderInvocation(input: {
  projectRoot: string;
  midiPath: string;
  outputPath: string;
  rendererCommand?: string;
  runnerProvenanceSha256?: string;
  classificationResolutionPath?: string;
}): ProcessInvocation {
  const args = [
    input.midiPath,
    input.outputPath,
    ...(input.runnerProvenanceSha256
      ? ["--runner-provenance-sha256", input.runnerProvenanceSha256]
      : []),
    ...(input.classificationResolutionPath
      ? ["--classification-resolution", input.classificationResolutionPath]
      : []),
  ];
  if (input.rendererCommand) {
    return { command: input.rendererCommand, args, cwd: input.projectRoot };
  }
  return {
    command: process.env.UV_PATH?.trim() || "uv",
    args: [
      "run", "--project", path.join(input.projectRoot, "tools", "symbolic-recreation"),
      "--python", "3.12", "musicue-render", ...args,
    ],
    cwd: input.projectRoot,
  };
}

export async function verifyMultipassRunnerOutput(
  directory: string,
  expected: {
    stems: readonly { role: string; path: string; sha256: string }[];
    settings: SymbolicMultipassSettings;
  },
): Promise<MultipassRunnerReceipt> {
  const receipt = multipassRunnerReceiptSchema.parse(
    await readSymbolicJson(path.join(directory, "receipt.json")),
  );
  if (
    receipt.model.variant !== expected.settings.model
    || receipt.device.requested !== expected.settings.device
    || receipt.decoding.dtype !== expected.settings.dtype
    || receipt.decoding.beam_size !== expected.settings.beamSize
    || receipt.decoding.cfg_coef !== expected.settings.cfgCoef
    || receipt.inputs.length !== expected.stems.length
  ) {
    throw new Error("Multipass runner receipt does not match requested settings.");
  }
  receipt.inputs.forEach((item, index) => {
    const stem = expected.stems[index];
    if (
      !stem
      || item.source_role !== stem.role
      || path.resolve(item.path) !== path.resolve(stem.path)
      || item.sha256 !== stem.sha256
    ) {
      throw new Error("Multipass runner receipt does not match its separated inputs.");
    }
  });
  const midi = await readFile(path.join(directory, "transcription.mid"));
  if (
    midi.byteLength !== receipt.output.bytes
    || createHash("sha256").update(midi).digest("hex") !== receipt.output.sha256
  ) {
    throw new Error("Multipass MIDI does not match its runner receipt.");
  }
  return receipt;
}

export async function verifySymbolicRenderOutput(directory: string, midiSha256: string) {
  const receipt = renderReceiptSchema.parse(
    await readSymbolicJson(path.join(directory, "render-receipt.json")),
  );
  if (receipt.input.sha256 !== midiSha256) {
    throw new Error("Rendered roles are not bound to the multipass MIDI.");
  }
  for (const output of receipt.outputs) {
    const filePath = path.join(directory, output.path);
    const bytes = await readFile(filePath);
    const metadata = inspectPcmWavHeader(bytes);
    if (
      bytes.byteLength !== output.bytes
      || metadata.checksumSha256 !== output.sha256
      || metadata.sampleRate !== 44_100
      || metadata.channels !== 2
      || metadata.bitsPerSample !== 24
      || metadata.frameCount !== 44_100 * 24
    ) {
      throw new Error(`Rendered symbolic role changed or is invalid: ${output.path}`);
    }
  }
  return receipt;
}

async function validateCompletedRecreation(
  destination: string,
  expected: {
    videoId: string;
    inputFingerprint: string;
    source: z.infer<typeof privateLibraryInventorySourceSchema>;
    checkpoint: PrivateLibrarySeparationCheckpoint;
    stems: readonly { role: string; path: string; sha256: string }[];
    settings: SymbolicMultipassSettings;
  },
): Promise<SymbolicMultipassManifest> {
  const manifest = symbolicMultipassManifestSchema.parse(
    await readSymbolicJson(path.join(destination, "orchestration.json")),
  );
  if (
    manifest.youtubeVideoId !== expected.videoId
    || manifest.inputFingerprint !== expected.inputFingerprint
    || JSON.stringify(manifest.source) !== JSON.stringify(expected.source)
    || manifest.separationCheckpoint.inputFingerprint !== expected.checkpoint.inputFingerprint
    || JSON.stringify(manifest.settings) !== JSON.stringify(expected.settings)
  ) {
    throw new Error("Existing recreation does not match current source, checkpoint, or settings.");
  }
  const runner = await verifyMultipassRunnerOutput(destination, expected);
  await verifySymbolicRenderOutput(path.join(destination, "rendered"), runner.output.sha256);
  return manifest;
}

export type RunSymbolicMultipassOptions = SymbolicMultipassArguments & {
  projectRoot?: string;
};

export async function runSymbolicMultipass(
  options: RunSymbolicMultipassOptions,
  dependencies: { runProcess: (invocation: ProcessInvocation) => Promise<ProcessResult> } = {
    runProcess: runBoundedProcess,
  },
): Promise<{
  status: "created" | "resumed";
  destination: string;
  manifest: SymbolicMultipassManifest;
}> {
  if (!options.videoId) throw new Error("A video ID is required.");
  const prepared = await prepareSymbolicMultipassSource({
    projectRoot: options.projectRoot,
    videoId: options.videoId,
    inventoryPath: options.inventoryPath,
    checkpointRoot: options.checkpointRoot,
    mediaRoot: options.mediaRoot,
  });
  const { projectRoot, source, checkpoint, stems } = prepared;
  const inputFingerprint = symbolicMultipassInputFingerprint({
    videoId: options.videoId,
    sourceSha256: source.sha256,
    checkpointFingerprint: checkpoint.inputFingerprint,
    stemHashes: stems.map((stem) => stem.sha256),
    settings: options.settings,
  });
  const outputRoot = path.resolve(projectRoot, options.outputRoot);
  const destination = path.join(outputRoot, options.videoId);
  try {
    const manifest = await validateCompletedRecreation(destination, {
      videoId: options.videoId,
      inputFingerprint,
      source,
      checkpoint,
      stems,
      settings: options.settings,
    });
    return { status: "resumed", destination, manifest };
  } catch (error) {
    if (await stat(destination).then(() => true, () => false)) throw error;
  }

  await mkdir(outputRoot, { recursive: true });
  const staging = path.join(
    outputRoot,
    `.${options.videoId}.staging-${process.pid}-${randomUUID()}`,
  );
  try {
    await dependencies.runProcess(buildMultipassRunnerInvocation({
      projectRoot,
      outputPath: staging,
      stems,
      settings: options.settings,
      runnerCommand: options.runnerCommand,
    }));
    const runner = await verifyMultipassRunnerOutput(staging, {
      stems,
      settings: options.settings,
    });
    const renderDirectory = path.join(staging, "rendered");
    await dependencies.runProcess(buildSymbolicRenderInvocation({
      projectRoot,
      midiPath: path.join(staging, "transcription.mid"),
      outputPath: renderDirectory,
      rendererCommand: options.rendererCommand,
    }));
    await verifySymbolicRenderOutput(renderDirectory, runner.output.sha256);
    const manifest = symbolicMultipassManifestSchema.parse({
      schemaVersion: 1,
      status: "COMPLETE",
      strategy: "SOURCE_ASSISTED_MULTIPASS",
      youtubeVideoId: options.videoId,
      inputFingerprint,
      completedAt: new Date().toISOString(),
      source,
      separationCheckpoint: {
        inputFingerprint: checkpoint.inputFingerprint,
        completedAt: checkpoint.completedAt,
        arrangementSlug: checkpoint.arrangement.slug,
        stemHashes: stems.map((stem) => stem.sha256),
      },
      settings: options.settings,
      artifacts: {
        midi: "transcription.mid",
        runnerReceipt: "receipt.json",
        renderDirectory: "rendered",
        renderReceipt: "rendered/render-receipt.json",
      },
      review: {
        required: true,
        promoted: false,
        reason: "A human listening comparison is required before game audio can change.",
      },
    });
    await writeFile(
      path.join(staging, "orchestration.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await rename(staging, destination);
    return { status: "created", destination, manifest };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : String(error);
    if (/(?:gated|access denied|401|403|model access)/iu.test(message)) {
      throw new Error(
        `MuScriptor ${options.settings.model} access is not ready. Accept its terms at https://huggingface.co/MuScriptor/muscriptor-${options.settings.model}, run "pnpm symbolic:auth", then retry. No recreation was promoted.`,
        { cause: error },
      );
    }
    throw error;
  }
}
