import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import {
  symbolicRecreationManifestSchema,
  verifyExistingSymbolicRecreation,
  type SymbolicRecreationManifest,
} from "./private-library-symbolic-recreation";
import {
  readSymbolicJson,
  renderReceiptSchema,
} from "./private-library-symbolic-multipass";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const isoTimestampSchema = z.string().datetime({ offset: true });
const outputRoleSchema = z.enum(["drums", "bass", "accompaniment", "lead"]);

const PCM_24_MIN = -8_388_608;
const PCM_24_MAX = 8_388_607;
const EXPECTED_SAMPLE_RATE = 44_100;
const EXPECTED_FRAME_COUNT = EXPECTED_SAMPLE_RATE * 24;

const artifactHashesSchema = z.object({
  orchestration: sha256Schema,
  runnerReceipt: sha256Schema,
  midi: sha256Schema,
  renderReceipt: sha256Schema,
}).strict();

const auditionStemSchema = z.object({
  ordinal: z.number().int().min(1).max(4),
  role: outputRoleSchema,
  label: z.string().min(1),
  path: z.string().regex(/^rendered\/\d{2}-[a-z]+\.wav$/u),
  bytes: z.number().int().positive().safe(),
  sha256: sha256Schema,
}).strict();

const auditionMixSchema = z.object({
  ordinal: z.number().int().min(1).max(4),
  revealedRoles: z.array(outputRoleSchema).min(1).max(4),
  path: z.string().regex(/^mixes\/\d{2}-[a-z-]+\.wav$/u),
  bytes: z.number().int().positive().safe(),
  sha256: sha256Schema,
  peak: z.number().finite().min(0).max(1),
}).strict();

export const symbolicAuditionReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("COMPLETE"),
  generator: z.literal("musicue-progressive-audition"),
  generatorVersion: z.literal(1),
  createdAt: isoTimestampSchema,
  youtubeVideoId: youtubeVideoIdSchema,
  auditionFingerprint: sha256Schema,
  recreation: z.object({
    profile: z.enum(["hybrid", "small"]),
    execution: z.enum(["HYBRID", "SMALL", "SMALL_FALLBACK"]),
    inputFingerprint: sha256Schema,
    artifactDirectory: z.string().min(1),
    artifactHashes: artifactHashesSchema,
    stems: z.array(auditionStemSchema).min(2).max(4),
  }).strict(),
  audio: z.object({
    sampleRate: z.number().int().positive().safe(),
    channels: z.literal(2),
    bitsPerSample: z.literal(24),
    frameCount: z.number().int().positive().safe(),
    durationMs: z.number().int().positive().safe(),
    mixing: z.literal("integer-pcm-prefix-sum-no-clipping-v1"),
  }).strict(),
  mixes: z.array(auditionMixSchema).min(2).max(4),
  page: z.object({
    path: z.literal("index.html"),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
  }).strict(),
  review: z.object({
    required: z.literal(true),
    decisionRecorded: z.literal(false),
    instruction: z.string().min(1),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  if (receipt.recreation.profile === "small" && receipt.recreation.execution !== "SMALL") {
    context.addIssue({
      code: "custom",
      path: ["recreation", "execution"],
      message: "The Small profile must have a direct Small execution.",
    });
  }
  if (receipt.recreation.profile === "hybrid" && receipt.recreation.execution === "SMALL") {
    context.addIssue({
      code: "custom",
      path: ["recreation", "execution"],
      message: "The hybrid profile cannot claim a direct Small execution.",
    });
  }
  if (receipt.mixes.length !== receipt.recreation.stems.length) {
    context.addIssue({
      code: "custom",
      path: ["mixes"],
      message: "Every revealed prefix must have one audition mix.",
    });
  }
  receipt.recreation.stems.forEach((stem, index) => {
    if (stem.ordinal !== index + 1) {
      context.addIssue({
        code: "custom",
        path: ["recreation", "stems", index, "ordinal"],
        message: "Stem ordinals must be contiguous.",
      });
    }
  });
  receipt.mixes.forEach((mix, index) => {
    const expectedRoles = receipt.recreation.stems
      .slice(0, index + 1)
      .map((stem) => stem.role);
    if (
      mix.ordinal !== index + 1
      || JSON.stringify(mix.revealedRoles) !== JSON.stringify(expectedRoles)
    ) {
      context.addIssue({
        code: "custom",
        path: ["mixes", index],
        message: "Mixes must describe each contiguous revealed prefix.",
      });
    }
  });
});

export type SymbolicAuditionReceipt = z.infer<typeof symbolicAuditionReceiptSchema>;

export type SymbolicAuditionArguments = {
  help: boolean;
  videoId?: string;
  profile: "hybrid" | "small";
  inventoryPath: string;
  checkpointRoot: string;
  mediaRoot: string;
  recreationRoot: string;
  outputRoot: string;
};

export function parseSymbolicAuditionArguments(
  argumentsList: readonly string[],
): SymbolicAuditionArguments {
  const parsed: SymbolicAuditionArguments = {
    help: false,
    profile: "hybrid",
    inventoryPath: "var/private-library/inventory.v1.json",
    checkpointRoot: "var/media/private/checkpoints",
    mediaRoot: "var/media",
    recreationRoot: "var/private-library/recreations",
    outputRoot: "var/private-library/auditions",
  };
  const fields = new Map<string, keyof Pick<
    SymbolicAuditionArguments,
    "inventoryPath" | "checkpointRoot" | "mediaRoot" | "recreationRoot" | "outputRoot"
  >>([
    ["--inventory", "inventoryPath"],
    ["--checkpoint-root", "checkpointRoot"],
    ["--media-root", "mediaRoot"],
    ["--recreation-root", "recreationRoot"],
    ["--output-root", "outputRoot"],
  ]);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
    if (argument === "--video-id") {
      if (parsed.videoId) throw new Error("Pass exactly one --video-id.");
      parsed.videoId = youtubeVideoIdSchema.parse(value);
    } else if (argument === "--profile") {
      parsed.profile = z.enum(["hybrid", "small"]).parse(value);
    } else {
      const field = fields.get(argument);
      if (!field) throw new Error(`Unknown audition option: ${argument}`);
      parsed[field] = value;
    }
    index += 1;
  }
  if (!parsed.help && !parsed.videoId) {
    throw new Error("Pass exactly one --video-id <11-character-id>.");
  }
  return parsed;
}

type DecodedPcm24 = {
  sampleRate: number;
  frameCount: number;
  samples: Int32Array;
};

function readSignedPcm24(payload: Uint8Array, offset: number): number {
  const unsigned = payload[offset]!
    | (payload[offset + 1]! << 8)
    | (payload[offset + 2]! << 16);
  return unsigned & 0x80_00_00 ? unsigned - 0x1_00_00_00 : unsigned;
}

function writeSignedPcm24(payload: Uint8Array, offset: number, value: number): void {
  const unsigned = value < 0 ? value + 0x1_00_00_00 : value;
  payload[offset] = unsigned & 0xff;
  payload[offset + 1] = (unsigned >>> 8) & 0xff;
  payload[offset + 2] = (unsigned >>> 16) & 0xff;
}

function decodeStrictStereoPcm24Wav(payload: Buffer): DecodedPcm24 {
  if (
    payload.byteLength < 44
    || payload.toString("ascii", 0, 4) !== "RIFF"
    || payload.toString("ascii", 8, 12) !== "WAVE"
    || payload.readUInt32LE(4) + 8 !== payload.byteLength
  ) {
    throw new Error("Audition source must be a complete RIFF/WAVE file.");
  }
  let cursor = 12;
  let format: { sampleRate: number; blockAlign: number; byteRate: number } | null = null;
  let data: { offset: number; bytes: number } | null = null;
  while (cursor + 8 <= payload.byteLength) {
    const id = payload.toString("ascii", cursor, cursor + 4);
    const size = payload.readUInt32LE(cursor + 4);
    const chunkOffset = cursor + 8;
    const next = chunkOffset + size + (size % 2);
    if (chunkOffset + size > payload.byteLength || next > payload.byteLength) {
      throw new Error("Audition WAV has a truncated chunk.");
    }
    if (id === "fmt ") {
      if (format || size !== 16) throw new Error("Audition WAV must have one canonical PCM fmt chunk.");
      const audioFormat = payload.readUInt16LE(chunkOffset);
      const channels = payload.readUInt16LE(chunkOffset + 2);
      const sampleRate = payload.readUInt32LE(chunkOffset + 4);
      const byteRate = payload.readUInt32LE(chunkOffset + 8);
      const blockAlign = payload.readUInt16LE(chunkOffset + 12);
      const bitsPerSample = payload.readUInt16LE(chunkOffset + 14);
      if (audioFormat !== 1 || channels !== 2 || bitsPerSample !== 24 || blockAlign !== 6) {
        throw new Error("Audition WAVs must be stereo, uncompressed 24-bit PCM.");
      }
      format = { sampleRate, blockAlign, byteRate };
    } else if (id === "data") {
      if (data) throw new Error("Audition WAV must have exactly one data chunk.");
      data = { offset: chunkOffset, bytes: size };
    }
    cursor = next;
  }
  if (cursor !== payload.byteLength || !format || !data) {
    throw new Error("Audition WAV is missing a complete fmt or data chunk.");
  }
  if (
    format.byteRate !== format.sampleRate * format.blockAlign
    || data.bytes <= 0
    || data.bytes % format.blockAlign !== 0
  ) {
    throw new Error("Audition WAV has inconsistent PCM framing.");
  }
  const frameCount = data.bytes / format.blockAlign;
  const samples = new Int32Array(frameCount * 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = readSignedPcm24(payload, data.offset + index * 3);
  }
  return { sampleRate: format.sampleRate, frameCount, samples };
}

function encodeStereoPcm24Wav(samples: Int32Array, sampleRate: number): Buffer {
  if (samples.length === 0 || samples.length % 2 !== 0) {
    throw new Error("A stereo audition mix requires complete sample pairs.");
  }
  const dataBytes = samples.length * 3;
  const payload = Buffer.alloc(44 + dataBytes);
  payload.write("RIFF", 0, "ascii");
  payload.writeUInt32LE(36 + dataBytes, 4);
  payload.write("WAVE", 8, "ascii");
  payload.write("fmt ", 12, "ascii");
  payload.writeUInt32LE(16, 16);
  payload.writeUInt16LE(1, 20);
  payload.writeUInt16LE(2, 22);
  payload.writeUInt32LE(sampleRate, 24);
  payload.writeUInt32LE(sampleRate * 6, 28);
  payload.writeUInt16LE(6, 32);
  payload.writeUInt16LE(24, 34);
  payload.write("data", 36, "ascii");
  payload.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < samples.length; index += 1) {
    writeSignedPcm24(payload, 44 + index * 3, samples[index]!);
  }
  return payload;
}

export type ProgressivePcm24Mix = {
  payload: Buffer;
  peak: number;
};

export function mixProgressiveStereoPcm24(
  stems: readonly Buffer[],
  expected?: { sampleRate: number; frameCount: number },
): ProgressivePcm24Mix[] {
  if (stems.length < 1 || stems.length > 4) {
    throw new Error("Audition mixing requires one to four ordered stems.");
  }
  const decoded = stems.map(decodeStrictStereoPcm24Wav);
  const sampleRate = expected?.sampleRate ?? decoded[0]!.sampleRate;
  const frameCount = expected?.frameCount ?? decoded[0]!.frameCount;
  for (const stem of decoded) {
    if (stem.sampleRate !== sampleRate || stem.frameCount !== frameCount) {
      throw new Error("Audition WAVs must have identical sample rates and frame counts.");
    }
  }
  const cumulative = new Int32Array(frameCount * 2);
  return decoded.map((stem, stemIndex) => {
    let maximumMagnitude = 0;
    for (let index = 0; index < cumulative.length; index += 1) {
      const mixed = cumulative[index]! + stem.samples[index]!;
      if (mixed < PCM_24_MIN || mixed > PCM_24_MAX) {
        throw new Error(
          `Progressive mix ${stemIndex + 1} clips at sample ${index}; no audition file was accepted.`,
        );
      }
      cumulative[index] = mixed;
      maximumMagnitude = Math.max(maximumMagnitude, Math.abs(mixed));
    }
    return {
      payload: encodeStereoPcm24Wav(cumulative, sampleRate),
      peak: Number((maximumMagnitude / Math.abs(PCM_24_MIN)).toFixed(8)),
    };
  });
}

type AuditionSourceStem = {
  ordinal: number;
  role: z.infer<typeof outputRoleSchema>;
  label: string;
  relativePath: string;
  bytes: number;
  sha256: string;
  payload: Buffer;
};

type AuditionSource = {
  projectRoot: string;
  directory: string;
  manifest: SymbolicRecreationManifest;
  artifactHashes: z.infer<typeof artifactHashesSchema>;
  stems: AuditionSourceStem[];
};

function sha256(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function hashJson(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\0`, "utf8")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

async function verifyCurrentAuditionSource(input: {
  projectRoot: string;
  arguments: SymbolicAuditionArguments & { videoId: string };
}): Promise<AuditionSource> {
  const recreationDirectory = path.resolve(
    input.projectRoot,
    input.arguments.recreationRoot,
    input.arguments.profile,
    input.arguments.videoId,
  );
  const exists = await stat(recreationDirectory).then(
    (facts) => facts.isDirectory(),
    () => false,
  );
  if (!exists) {
    throw new Error(
      `No ${input.arguments.profile} recreation exists for ${input.arguments.videoId}; run library:recreate first.`,
    );
  }
  const orchestrationPath = path.join(recreationDirectory, "orchestration.json");
  const manifest = symbolicRecreationManifestSchema.parse(
    await readSymbolicJson(orchestrationPath),
  );
  if (
    manifest.youtubeVideoId !== input.arguments.videoId
    || manifest.profile !== input.arguments.profile
  ) {
    throw new Error("The recreation directory does not match the requested video and profile.");
  }

  const verified = await verifyExistingSymbolicRecreation({
    help: false,
    projectRoot: input.projectRoot,
    videoId: input.arguments.videoId,
    inventoryPath: input.arguments.inventoryPath,
    checkpointRoot: input.arguments.checkpointRoot,
    mediaRoot: input.arguments.mediaRoot,
    outputRoot: input.arguments.recreationRoot,
    settings: manifest.settings,
  });
  if (verified.status !== "resumed" || path.resolve(verified.destination) !== recreationDirectory) {
    throw new Error("Audition verification may not create or replace a recreation.");
  }

  const runnerReceiptPath = path.join(recreationDirectory, manifest.artifacts.runnerReceipt);
  const midiPath = path.join(recreationDirectory, manifest.artifacts.midi);
  const renderReceiptPath = path.join(recreationDirectory, manifest.artifacts.renderReceipt);
  const [orchestration, runnerReceipt, midi, renderReceiptBytes] = await Promise.all([
    readFile(orchestrationPath),
    readFile(runnerReceiptPath),
    readFile(midiPath),
    readFile(renderReceiptPath),
  ]);
  const renderReceipt = renderReceiptSchema.parse(JSON.parse(renderReceiptBytes.toString("utf8")));
  const stems = await Promise.all(renderReceipt.outputs.map(async (output) => {
    const relativePath = `${manifest.artifacts.renderDirectory}/${output.path}`;
    const payload = await readFile(path.join(recreationDirectory, relativePath));
    if (payload.byteLength !== output.bytes || sha256(payload) !== output.sha256) {
      throw new Error(`Rendered audition source changed: ${relativePath}`);
    }
    return {
      ordinal: output.ordinal,
      role: output.role,
      label: output.label,
      relativePath,
      bytes: output.bytes,
      sha256: output.sha256,
      payload,
    };
  }));
  return {
    projectRoot: input.projectRoot,
    directory: recreationDirectory,
    manifest,
    artifactHashes: {
      orchestration: sha256(orchestration),
      runnerReceipt: sha256(runnerReceipt),
      midi: sha256(midi),
      renderReceipt: sha256(renderReceiptBytes),
    },
    stems,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildSymbolicAuditionPage(input: {
  videoId: string;
  fingerprint: string;
  mixes: readonly { ordinal: number; path: string; revealedLabels: string[] }[];
}): string {
  const cards = input.mixes.map((mix) => {
    const revealed = mix.revealedLabels.join(" + ");
    return `
      <section class="mix-card">
        <p class="eyebrow">Prefix ${mix.ordinal} of ${input.mixes.length}</p>
        <h2>${escapeHtml(revealed)}</h2>
        <audio controls preload="metadata" src="${escapeHtml(mix.path)}" aria-label="Play prefix ${mix.ordinal}: ${escapeHtml(revealed)}"></audio>
      </section>`;
  }).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MusiCue progressive audition — ${escapeHtml(input.videoId)}</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #09100f; color: #eefaf5; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: radial-gradient(circle at top, #18352e, #09100f 42rem); }
    main { width: min(52rem, calc(100% - 2rem)); margin: 0 auto; padding: 3rem 0 5rem; }
    .badge { display: inline-block; padding: .45rem .7rem; border: 1px solid #407669; border-radius: 999px; color: #9de4cf; }
    h1 { margin: 1rem 0 .5rem; font-size: clamp(2rem, 7vw, 4rem); line-height: 1; }
    .lede { max-width: 42rem; color: #b7c9c3; line-height: 1.6; }
    .notice { margin: 1.5rem 0; padding: 1rem; border-left: .25rem solid #ffc45c; background: #2a2417; color: #ffe0a6; }
    .mixes { display: grid; gap: 1rem; margin-top: 2rem; }
    .mix-card { padding: 1.25rem; border: 1px solid #29463f; border-radius: 1rem; background: #101b19; }
    .eyebrow { margin: 0; color: #79ceb6; font-size: .8rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    h2 { margin: .35rem 0 1rem; font-size: 1.2rem; }
    audio { width: 100%; min-height: 3rem; }
    code { overflow-wrap: anywhere; color: #9de4cf; }
    footer { margin-top: 2rem; color: #8da09a; font-size: .85rem; line-height: 1.6; }
    a { color: #8adbc3; }
  </style>
</head>
<body>
  <main>
    <span class="badge">Local review · ${escapeHtml(input.videoId)}</span>
    <h1>Progressive audition</h1>
    <p class="lede">Listen in order. Each player adds exactly one rendered layer, matching what a player would hear as cues are revealed.</p>
    <p class="notice"><strong>Listening only:</strong> this page does not approve, publish, upload, or change any database record.</p>
    <div class="mixes">${cards}
    </div>
    <footer>
      <p>Check recognizable melody and rhythm, common timing at every attack, useful layer order, and the absence of clipping or distracting transcription artifacts.</p>
      <p>Artifact fingerprint: <code>${escapeHtml(input.fingerprint)}</code><br><a href="./receipt.json">Open the hash receipt</a></p>
    </footer>
  </main>
  <script>
    for (const player of document.querySelectorAll('audio')) {
      player.addEventListener('play', () => {
        for (const other of document.querySelectorAll('audio')) if (other !== player) other.pause();
      });
    }
  </script>
</body>
</html>
`;
}

function normalizeRelativePath(value: string): string {
  return value.replaceAll("\\", "/");
}

type PreparedAudition = {
  fingerprint: string;
  page: Buffer;
  receiptCore: Omit<SymbolicAuditionReceipt, "createdAt">;
  mixPayloads: Buffer[];
};

function prepareAuditionFiles(source: AuditionSource): PreparedAudition {
  for (const stem of source.stems) {
    if (stem.payload.byteLength !== stem.bytes || sha256(stem.payload) !== stem.sha256) {
      throw new Error(`Audition input is not hash-bound to ${stem.relativePath}.`);
    }
  }
  const mixes = mixProgressiveStereoPcm24(
    source.stems.map((stem) => stem.payload),
    { sampleRate: EXPECTED_SAMPLE_RATE, frameCount: EXPECTED_FRAME_COUNT },
  );
  const artifactDirectory = normalizeRelativePath(
    path.relative(source.projectRoot, source.directory),
  );
  const recreationStems = source.stems.map((stem) => auditionStemSchema.parse({
    ordinal: stem.ordinal,
    role: stem.role,
    label: stem.label,
    path: normalizeRelativePath(stem.relativePath),
    bytes: stem.bytes,
    sha256: stem.sha256,
  }));
  const fingerprint = hashJson("musicue-progressive-audition-v1", {
    youtubeVideoId: source.manifest.youtubeVideoId,
    profile: source.manifest.profile,
    execution: source.manifest.execution,
    inputFingerprint: source.manifest.inputFingerprint,
    artifactHashes: source.artifactHashes,
    stems: recreationStems,
    mixing: "integer-pcm-prefix-sum-no-clipping-v1",
  });
  const mixRecords = mixes.map((mix, index) => {
    const stem = source.stems[index]!;
    const name = index === 0
      ? `01-${stem.role}.wav`
      : `${String(index + 1).padStart(2, "0")}-through-${stem.role}.wav`;
    return auditionMixSchema.parse({
      ordinal: index + 1,
      revealedRoles: source.stems.slice(0, index + 1).map((item) => item.role),
      path: `mixes/${name}`,
      bytes: mix.payload.byteLength,
      sha256: sha256(mix.payload),
      peak: mix.peak,
    });
  });
  const page = Buffer.from(buildSymbolicAuditionPage({
    videoId: source.manifest.youtubeVideoId,
    fingerprint,
    mixes: mixRecords.map((mix, index) => ({
      ordinal: mix.ordinal,
      path: mix.path,
      revealedLabels: source.stems.slice(0, index + 1).map((stem) => stem.label),
    })),
  }), "utf8");
  const receiptCore = {
    schemaVersion: 1 as const,
    status: "COMPLETE" as const,
    generator: "musicue-progressive-audition" as const,
    generatorVersion: 1 as const,
    youtubeVideoId: source.manifest.youtubeVideoId,
    auditionFingerprint: fingerprint,
    recreation: {
      profile: source.manifest.profile,
      execution: source.manifest.execution,
      inputFingerprint: source.manifest.inputFingerprint,
      artifactDirectory,
      artifactHashes: source.artifactHashes,
      stems: recreationStems,
    },
    audio: {
      sampleRate: EXPECTED_SAMPLE_RATE,
      channels: 2 as const,
      bitsPerSample: 24 as const,
      frameCount: EXPECTED_FRAME_COUNT,
      durationMs: 24_000,
      mixing: "integer-pcm-prefix-sum-no-clipping-v1" as const,
    },
    mixes: mixRecords,
    page: {
      path: "index.html" as const,
      bytes: page.byteLength,
      sha256: sha256(page),
    },
    review: {
      required: true as const,
      decisionRecorded: false as const,
      instruction: "Listen to every progressive prefix before recording a separate hash-bound review decision.",
    },
  };
  symbolicAuditionReceiptSchema.parse({
    ...receiptCore,
    createdAt: new Date().toISOString(),
  });
  return { fingerprint, page, receiptCore, mixPayloads: mixes.map((mix) => mix.payload) };
}

async function verifyAuditionDirectory(
  destination: string,
  prepared: PreparedAudition,
): Promise<SymbolicAuditionReceipt> {
  const receipt = symbolicAuditionReceiptSchema.parse(
    await readSymbolicJson(path.join(destination, "receipt.json")),
  );
  const expected = symbolicAuditionReceiptSchema.parse({
    ...prepared.receiptCore,
    createdAt: receipt.createdAt,
  });
  if (JSON.stringify(receipt) !== JSON.stringify(expected)) {
    throw new Error("Existing audition receipt does not match the current recreation.");
  }
  const page = await readFile(path.join(destination, receipt.page.path));
  if (
    page.byteLength !== prepared.page.byteLength
    || sha256(page) !== receipt.page.sha256
    || !page.equals(prepared.page)
  ) {
    throw new Error("Existing audition review page changed.");
  }
  for (let index = 0; index < receipt.mixes.length; index += 1) {
    const record = receipt.mixes[index]!;
    const expectedPayload = prepared.mixPayloads[index]!;
    const payload = await readFile(path.join(destination, ...record.path.split("/")));
    if (
      payload.byteLength !== record.bytes
      || sha256(payload) !== record.sha256
      || !payload.equals(expectedPayload)
    ) {
      throw new Error(`Existing audition mix changed: ${record.path}`);
    }
    mixProgressiveStereoPcm24([payload], {
      sampleRate: receipt.audio.sampleRate,
      frameCount: receipt.audio.frameCount,
    });
  }
  return receipt;
}

export async function writeSymbolicAudition(input: {
  source: AuditionSource;
  outputRoot: string;
}): Promise<{
  status: "created" | "resumed";
  destination: string;
  pagePath: string;
  receipt: SymbolicAuditionReceipt;
}> {
  const prepared = prepareAuditionFiles(input.source);
  const parent = path.resolve(
    input.source.projectRoot,
    input.outputRoot,
    input.source.manifest.profile,
    input.source.manifest.youtubeVideoId,
  );
  const destination = path.join(parent, prepared.fingerprint);
  if (await stat(destination).then((facts) => facts.isDirectory(), () => false)) {
    const receipt = await verifyAuditionDirectory(destination, prepared);
    return {
      status: "resumed",
      destination,
      pagePath: path.join(destination, receipt.page.path),
      receipt,
    };
  }

  await mkdir(parent, { recursive: true });
  const staging = path.join(
    parent,
    `.${prepared.fingerprint}.staging-${process.pid}-${randomUUID()}`,
  );
  try {
    await mkdir(path.join(staging, "mixes"), { recursive: true });
    for (let index = 0; index < prepared.receiptCore.mixes.length; index += 1) {
      const record = prepared.receiptCore.mixes[index]!;
      await writeFile(
        path.join(staging, ...record.path.split("/")),
        prepared.mixPayloads[index]!,
        { flag: "wx" },
      );
    }
    await writeFile(path.join(staging, "index.html"), prepared.page, { flag: "wx" });
    const receipt = symbolicAuditionReceiptSchema.parse({
      ...prepared.receiptCore,
      createdAt: new Date().toISOString(),
    });
    await writeFile(
      path.join(staging, "receipt.json"),
      `${JSON.stringify(receipt, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await verifyAuditionDirectory(staging, prepared);
    try {
      await rename(staging, destination);
    } catch (error) {
      if (!await stat(destination).then((facts) => facts.isDirectory(), () => false)) throw error;
      await rm(staging, { recursive: true, force: true });
      const concurrentReceipt = await verifyAuditionDirectory(destination, prepared);
      return {
        status: "resumed",
        destination,
        pagePath: path.join(destination, concurrentReceipt.page.path),
        receipt: concurrentReceipt,
      };
    }
    return {
      status: "created",
      destination,
      pagePath: path.join(destination, "index.html"),
      receipt,
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function prepareSymbolicRecreationAudition(
  arguments_: SymbolicAuditionArguments,
  options: { projectRoot?: string } = {},
): Promise<Awaited<ReturnType<typeof writeSymbolicAudition>>> {
  if (!arguments_.videoId) throw new Error("A video ID is required.");
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const source = await verifyCurrentAuditionSource({
    projectRoot,
    arguments: { ...arguments_, videoId: arguments_.videoId },
  });
  return writeSymbolicAudition({ source, outputRoot: arguments_.outputRoot });
}
