import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const outputRoleSchema = z.enum(["drums", "bass", "accompaniment", "lead"]);

const sha256 = (payload: Buffer | string) => createHash("sha256").update(payload).digest("hex");

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("Classification evidence cannot contain undefined values.");
  return encoded;
}

export function midiClassificationSubjectSha256(input: {
  input: {
    bytes: number;
    sha256: string;
    midi_format: number;
    track_count: number;
    ticks_per_beat: number;
  };
  runner_provenance_sha256: string;
  classifier: { name: string; version: string; source_sha256: string };
  classification: unknown;
}): string {
  return sha256(Buffer.concat([
    Buffer.from("musicue-midi-classification-review-v1\0", "utf8"),
    Buffer.from(canonicalJson({
      input: {
        bytes: input.input.bytes,
        sha256: input.input.sha256,
        midi_format: input.input.midi_format,
        track_count: input.input.track_count,
        ticks_per_beat: input.input.ticks_per_beat,
      },
      runner_provenance_sha256: input.runner_provenance_sha256,
      classifier: input.classifier,
      classification: input.classification,
    }), "utf8"),
  ]));
}

const classificationTrackSchema = z.object({
  index: z.number().int().nonnegative().safe(),
  name: z.string().min(1),
  note_count: z.number().int().positive().safe(),
  channels: z.array(z.number().int().min(0).max(15)),
  programs: z.array(z.number().int().min(0).max(127)),
  candidates: z.array(outputRoleSchema),
  assigned_role: outputRoleSchema.nullable(),
  evidence: z.array(z.string().min(1)).min(1),
}).strict();

export const midiClassificationReceiptSchema = z.object({
  schema_version: z.literal(2),
  status: z.literal("needs_review"),
  created_at: z.string().datetime({ offset: true }),
  input: z.object({
    path: z.string().min(1),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    midi_format: z.literal(1),
    track_count: z.number().int().min(2).safe(),
    ticks_per_beat: z.number().int().positive().safe(),
  }).strict(),
  renderer: z.object({
    name: z.literal("MusiCue deterministic MIDI renderer"),
    version: z.string().min(1),
  }).strict(),
  runner_provenance_sha256: sha256Schema,
  classifier: z.object({
    name: z.literal("musicue-midi-role-classifier"),
    version: z.string().min(1),
    source_sha256: sha256Schema,
  }).strict(),
  subject_sha256: sha256Schema,
  classification: z.object({
    reason: z.string().min(1),
    tracks: z.array(classificationTrackSchema).min(1),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  const indexes = receipt.classification.tracks.map((track) => track.index);
  if (JSON.stringify(indexes) !== JSON.stringify([...new Set(indexes)].sort((a, b) => a - b))) {
    context.addIssue({
      code: "custom",
      path: ["classification", "tracks"],
      message: "Track indexes must be sorted and unique.",
    });
  }
  for (const [index, track] of receipt.classification.tracks.entries()) {
    if (track.index >= receipt.input.track_count) {
      context.addIssue({
        code: "custom",
        path: ["classification", "tracks", index, "index"],
        message: "Track index must identify a track in the bound MIDI file.",
      });
    }
    for (const field of ["channels", "programs"] as const) {
      const values = track[field];
      if (JSON.stringify(values) !== JSON.stringify([...new Set(values)].sort((a, b) => a - b))) {
        context.addIssue({
          code: "custom",
          path: ["classification", "tracks", index, field],
          message: `${field} must be sorted and unique.`,
        });
      }
    }
    const canonicalCandidates = outputRoleSchema.options.filter((role) =>
      track.candidates.includes(role));
    if (JSON.stringify(track.candidates) !== JSON.stringify(canonicalCandidates)) {
      context.addIssue({
        code: "custom",
        path: ["classification", "tracks", index, "candidates"],
        message: "Candidates must be unique and in canonical role order.",
      });
    }
    if (track.evidence.length !== new Set(track.evidence).size) {
      context.addIssue({
        code: "custom",
        path: ["classification", "tracks", index, "evidence"],
        message: "Evidence must not contain duplicates.",
      });
    }
    if (track.assigned_role !== null && (
      track.candidates.length !== 1 || track.candidates[0] !== track.assigned_role
    )) {
      context.addIssue({
        code: "custom",
        path: ["classification", "tracks", index, "assigned_role"],
        message: "A deterministic track must expose only its assigned role.",
      });
    }
  }
  if (!receipt.classification.tracks.some((track) => track.assigned_role === null)) {
    context.addIssue({
      code: "custom",
      path: ["classification", "tracks"],
      message: "A review receipt must contain an unresolved track.",
    });
  }
  if (receipt.subject_sha256 !== midiClassificationSubjectSha256(receipt)) {
    context.addIssue({
      code: "custom",
      path: ["subject_sha256"],
      message: "Classification subject fingerprint is stale or invalid.",
    });
  }
});

export const midiClassificationReviewContextSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal("NEEDS_REVIEW"),
  capturedAt: z.string().datetime({ offset: true }),
  youtubeVideoId: youtubeVideoIdSchema,
  profile: z.enum(["hybrid", "small"]),
  recreationInputFingerprint: sha256Schema,
  expectedRoles: z.array(outputRoleSchema).min(2).max(4),
  midi: z.object({ bytes: z.number().int().positive().safe(), sha256: sha256Schema }).strict(),
  runner: z.object({
    receiptBytes: z.number().int().positive().safe(),
    receiptSha256: sha256Schema,
    provenanceSha256: sha256Schema,
  }).strict(),
  classifier: z.object({
    name: z.literal("musicue-midi-role-classifier"),
    version: z.string().min(1),
    sourceSha256: sha256Schema,
  }).strict(),
  classificationSubjectSha256: sha256Schema,
}).strict().superRefine((context, refinement) => {
  const canonical = outputRoleSchema.options.filter((role) => context.expectedRoles.includes(role));
  if (JSON.stringify(context.expectedRoles) !== JSON.stringify(canonical)) {
    refinement.addIssue({
      code: "custom",
      path: ["expectedRoles"],
      message: "Expected roles must be unique and canonical.",
    });
  }
});

export const midiClassificationResolutionSchema = z.object({
  schema_version: z.literal(1),
  status: z.literal("approved"),
  reviewed_at: z.string().datetime({ offset: true }),
  reviewed_by: z.string().trim().min(1).max(200),
  subject_sha256: sha256Schema,
  input_sha256: sha256Schema,
  runner_provenance_sha256: sha256Schema,
  classifier_sha256: sha256Schema,
  assignments: z.array(z.object({
    track_index: z.number().int().nonnegative().safe(),
    assigned_role: outputRoleSchema,
  }).strict()).min(1),
}).strict().superRefine((resolution, context) => {
  const indexes = resolution.assignments.map((assignment) => assignment.track_index);
  if (JSON.stringify(indexes) !== JSON.stringify([...new Set(indexes)].sort((a, b) => a - b))) {
    context.addIssue({
      code: "custom",
      path: ["assignments"],
      message: "Assignments must be sorted by unique track index.",
    });
  }
});

export type MidiClassificationReceipt = z.infer<typeof midiClassificationReceiptSchema>;
export type MidiClassificationResolution = z.infer<typeof midiClassificationResolutionSchema>;

export function symbolicRunnerProvenanceFingerprint(receipt: object): string {
  const normalized = structuredClone(receipt) as Record<string, unknown>;
  delete normalized.created_at;
  return sha256(
    Buffer.concat([
      Buffer.from("musicue-symbolic-runner-provenance-v1\0", "utf8"),
      Buffer.from(JSON.stringify(normalized), "utf8"),
    ]),
  );
}

export function classificationReviewRoot(profileRoot: string): string {
  return path.join(path.resolve(profileRoot), ".classification-reviews");
}

export function classificationReviewDirectory(input: {
  profileRoot: string;
  videoId: string;
  recreationInputFingerprint: string;
  classifierSha256: string;
  midiSha256: string;
}): string {
  youtubeVideoIdSchema.parse(input.videoId);
  for (const digest of [
    input.recreationInputFingerprint,
    input.classifierSha256,
    input.midiSha256,
  ]) sha256Schema.parse(digest);
  return path.join(
    classificationReviewRoot(input.profileRoot),
    input.videoId,
    input.recreationInputFingerprint,
    `${input.classifierSha256}-${input.midiSha256}`,
  );
}

async function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then((value) => value.isFile() || value.isDirectory(), () => false);
}

async function readRegularReviewFile(filePath: string): Promise<Buffer> {
  const before = await lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`Classification review evidence must be a regular file: ${filePath}`);
  }
  const payload = await readFile(filePath);
  const after = await lstat(filePath);
  if (
    !after.isFile()
    || after.isSymbolicLink()
    || before.dev !== after.dev
    || before.ino !== after.ino
    || before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
    || payload.byteLength !== after.size
  ) {
    throw new Error(`Classification review evidence changed while it was being read: ${filePath}`);
  }
  return payload;
}

export async function readMidiClassificationReview(
  directory: string,
  expected?: {
    videoId: string;
    profile: "hybrid" | "small";
    recreationInputFingerprint: string;
    runnerProvenanceSha256?: string;
    midiSha256?: string;
    classifierSha256?: string;
  },
) {
  const resolved = path.resolve(directory);
  const directoryFacts = await lstat(resolved);
  if (!directoryFacts.isDirectory() || directoryFacts.isSymbolicLink()) {
    throw new Error("Classification review package must be a real directory.");
  }
  const [contextBytes, receiptBytes, midiBytes, runnerReceiptBytes] = await Promise.all([
    readRegularReviewFile(path.join(resolved, "review-context.json")),
    readRegularReviewFile(path.join(resolved, "classification-receipt.json")),
    readRegularReviewFile(path.join(resolved, "transcription.mid")),
    readRegularReviewFile(path.join(resolved, "runner-receipt.json")),
  ]);
  const context = midiClassificationReviewContextSchema.parse(
    JSON.parse(contextBytes.toString("utf8")) as unknown,
  );
  const receipt = midiClassificationReceiptSchema.parse(
    JSON.parse(receiptBytes.toString("utf8")) as unknown,
  );
  if (
    context.midi.bytes !== midiBytes.byteLength
    || context.midi.sha256 !== sha256(midiBytes)
    || context.runner.receiptBytes !== runnerReceiptBytes.byteLength
    || context.runner.receiptSha256 !== sha256(runnerReceiptBytes)
    || context.runner.provenanceSha256 !== receipt.runner_provenance_sha256
    || context.classifier.name !== receipt.classifier.name
    || context.classifier.version !== receipt.classifier.version
    || context.classifier.sourceSha256 !== receipt.classifier.source_sha256
    || context.classificationSubjectSha256 !== receipt.subject_sha256
    || context.midi.bytes !== receipt.input.bytes
    || context.midi.sha256 !== receipt.input.sha256
  ) {
    throw new Error("Classification review package is stale or internally inconsistent.");
  }
  if (expected && (
    context.youtubeVideoId !== expected.videoId
    || context.profile !== expected.profile
    || context.recreationInputFingerprint !== expected.recreationInputFingerprint
    || (expected.runnerProvenanceSha256 !== undefined
      && context.runner.provenanceSha256 !== expected.runnerProvenanceSha256)
    || (expected.midiSha256 !== undefined && context.midi.sha256 !== expected.midiSha256)
    || (expected.classifierSha256 !== undefined
      && context.classifier.sourceSha256 !== expected.classifierSha256)
  )) {
    throw new Error("Classification review package does not match the current recreation input.");
  }
  const resolutionPath = path.join(resolved, "classification-resolution.json");
  const resolutionBytes = await readRegularReviewFile(resolutionPath).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  const resolution = resolutionBytes
    ? midiClassificationResolutionSchema.parse(
        JSON.parse(resolutionBytes.toString("utf8")) as unknown,
      )
    : null;
  if (resolution && (
    resolution.subject_sha256 !== receipt.subject_sha256
    || resolution.input_sha256 !== receipt.input.sha256
    || resolution.runner_provenance_sha256 !== receipt.runner_provenance_sha256
    || resolution.classifier_sha256 !== receipt.classifier.source_sha256
  )) {
    throw new Error("Classification resolution is stale for this review package.");
  }
  return {
    directory: resolved,
    context,
    receipt,
    receiptBytes,
    resolution,
    resolutionBytes,
    resolutionSha256: resolutionBytes ? sha256(resolutionBytes) : null,
    resolutionPath,
  };
}

export async function persistMidiClassificationReview(input: {
  profileRoot: string;
  videoId: string;
  profile: "hybrid" | "small";
  recreationInputFingerprint: string;
  midiPath: string;
  runnerReceiptPath: string;
  runnerProvenanceSha256: string;
  classificationReceiptPath: string;
  expectedRoles: readonly z.infer<typeof outputRoleSchema>[];
}): Promise<string> {
  const [midiBytes, runnerReceiptBytes, classificationReceiptBytes] = await Promise.all([
    readFile(input.midiPath),
    readFile(input.runnerReceiptPath),
    readFile(input.classificationReceiptPath),
  ]);
  const receipt = midiClassificationReceiptSchema.parse(
    JSON.parse(classificationReceiptBytes.toString("utf8")) as unknown,
  );
  if (
    receipt.input.bytes !== midiBytes.byteLength
    || receipt.input.sha256 !== sha256(midiBytes)
    || receipt.runner_provenance_sha256 !== input.runnerProvenanceSha256
  ) {
    throw new Error("Renderer classification receipt is not bound to this runner output.");
  }
  const destination = classificationReviewDirectory({
    profileRoot: input.profileRoot,
    videoId: input.videoId,
    recreationInputFingerprint: input.recreationInputFingerprint,
    classifierSha256: receipt.classifier.source_sha256,
    midiSha256: receipt.input.sha256,
  });
  if (await exists(destination)) {
    await readMidiClassificationReview(destination, {
      videoId: input.videoId,
      profile: input.profile,
      recreationInputFingerprint: input.recreationInputFingerprint,
      runnerProvenanceSha256: input.runnerProvenanceSha256,
      midiSha256: receipt.input.sha256,
      classifierSha256: receipt.classifier.source_sha256,
    });
    return destination;
  }
  const context = midiClassificationReviewContextSchema.parse({
    schemaVersion: 1,
    status: "NEEDS_REVIEW",
    capturedAt: new Date().toISOString(),
    youtubeVideoId: input.videoId,
    profile: input.profile,
    recreationInputFingerprint: input.recreationInputFingerprint,
    expectedRoles: input.expectedRoles,
    midi: { bytes: midiBytes.byteLength, sha256: sha256(midiBytes) },
    runner: {
      receiptBytes: runnerReceiptBytes.byteLength,
      receiptSha256: sha256(runnerReceiptBytes),
      provenanceSha256: input.runnerProvenanceSha256,
    },
    classifier: {
      name: receipt.classifier.name,
      version: receipt.classifier.version,
      sourceSha256: receipt.classifier.source_sha256,
    },
    classificationSubjectSha256: receipt.subject_sha256,
  });
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, ".classification-review-staging-"));
  try {
    await Promise.all([
      writeFile(
        path.join(staging, "review-context.json"),
        `${JSON.stringify(context, null, 2)}\n`,
        { encoding: "utf8", flag: "wx" },
      ),
      copyFile(input.classificationReceiptPath, path.join(staging, "classification-receipt.json"), constants.COPYFILE_EXCL),
      copyFile(input.midiPath, path.join(staging, "transcription.mid"), constants.COPYFILE_EXCL),
      copyFile(input.runnerReceiptPath, path.join(staging, "runner-receipt.json"), constants.COPYFILE_EXCL),
    ]);
    await readMidiClassificationReview(staging, {
      videoId: input.videoId,
      profile: input.profile,
      recreationInputFingerprint: input.recreationInputFingerprint,
      runnerProvenanceSha256: input.runnerProvenanceSha256,
    });
    await rename(staging, destination);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return destination;
}

export async function findMidiClassificationReviews(input: {
  profileRoot: string;
  videoId?: string;
  recreationInputFingerprint?: string;
  classifierSha256?: string;
}) {
  const root = classificationReviewRoot(input.profileRoot);
  const results: Awaited<ReturnType<typeof readMidiClassificationReview>>[] = [];
  const videoIds = input.videoId
    ? [input.videoId]
    : await readdir(root, { withFileTypes: true }).then(
        (entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
        () => [],
      );
  for (const videoId of videoIds) {
    if (!youtubeVideoIdSchema.safeParse(videoId).success) continue;
    const videoRoot = path.join(root, videoId);
    const fingerprints = await readdir(videoRoot, { withFileTypes: true }).then(
      (entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      () => [],
    );
    for (const fingerprint of fingerprints) {
      if (!sha256Schema.safeParse(fingerprint).success) continue;
      if (input.recreationInputFingerprint && fingerprint !== input.recreationInputFingerprint) continue;
      const fingerprintRoot = path.join(videoRoot, fingerprint);
      const packages = await readdir(fingerprintRoot, { withFileTypes: true }).then(
        (entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
        () => [],
      );
      for (const packageName of packages) {
        if (!/^[a-f\d]{64}-[a-f\d]{64}$/u.test(packageName)) continue;
        const review = await readMidiClassificationReview(path.join(fingerprintRoot, packageName));
        if (
          input.classifierSha256
          && review.context.classifier.sourceSha256 !== input.classifierSha256
        ) continue;
        results.push(review);
      }
    }
  }
  const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  return results.sort((left, right) =>
    compare(left.context.youtubeVideoId, right.context.youtubeVideoId)
    || compare(
      left.context.classificationSubjectSha256,
      right.context.classificationSubjectSha256,
    ));
}

export async function approveMidiClassificationReview(input: {
  directory: string;
  reviewedBy: string;
  assignments: ReadonlyMap<number, z.infer<typeof outputRoleSchema>>;
}) {
  const review = await readMidiClassificationReview(input.directory);
  if (review.resolution) throw new Error("This classification review already has an immutable decision.");
  const unresolved = review.receipt.classification.tracks.filter(
    (track) => track.assigned_role === null,
  );
  if (
    input.assignments.size !== unresolved.length
    || unresolved.some((track) => !input.assignments.has(track.index))
  ) {
    throw new Error("Assign every and only unresolved track shown by the review.");
  }
  const assignments = unresolved.map((track) => {
    const role = input.assignments.get(track.index)!;
    if (!track.candidates.includes(role)) {
      throw new Error(
        `Track ${track.index} cannot use ${role}; allowed roles: ${track.candidates.join(", ") || "none"}.`,
      );
    }
    if (track.channels.includes(9) && track.channels.some((channel) => channel !== 9)) {
      throw new Error(`Track ${track.index} mixes percussion and pitched channels and cannot be resolved safely.`);
    }
    if (role === "drums" && !track.channels.includes(9)) {
      throw new Error(`Track ${track.index} is not on General MIDI percussion channel 10.`);
    }
    if (role !== "drums" && track.channels.includes(9)) {
      throw new Error(
        `Track ${track.index} is on General MIDI percussion channel 10 and cannot use ${role}.`,
      );
    }
    return { track_index: track.index, assigned_role: role };
  });
  const deterministicRoles = review.receipt.classification.tracks.flatMap((track) =>
    track.assigned_role ? [track.assigned_role] : []);
  const roleSet = new Set([...deterministicRoles, ...assignments.map((item) => item.assigned_role)]);
  const roles = outputRoleSchema.options.filter((role) => roleSet.has(role));
  if (JSON.stringify(roles) !== JSON.stringify(review.context.expectedRoles)) {
    throw new Error(
      `The resolved roles must exactly match the runner roles: ${review.context.expectedRoles.join(", ")}.`,
    );
  }
  const resolution = midiClassificationResolutionSchema.parse({
    schema_version: 1,
    status: "approved",
    reviewed_at: new Date().toISOString(),
    reviewed_by: input.reviewedBy,
    subject_sha256: review.receipt.subject_sha256,
    input_sha256: review.receipt.input.sha256,
    runner_provenance_sha256: review.receipt.runner_provenance_sha256,
    classifier_sha256: review.receipt.classifier.source_sha256,
    assignments,
  });
  const temporary = `${review.resolutionPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(resolution, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    // Linking a complete temporary file makes the create exclusive and atomic:
    // unlike rename, it can never replace an approval won by a concurrent reviewer.
    await link(temporary, review.resolutionPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") {
        throw new Error("This classification review already has an immutable decision.");
      }
      throw error;
    });
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await rm(temporary, { force: true });
  await readMidiClassificationReview(review.directory);
  return { path: review.resolutionPath, resolution };
}

export function formatMidiClassificationReview(
  review: Awaited<ReturnType<typeof readMidiClassificationReview>>,
): string {
  const lines = [
    `${review.context.youtubeVideoId} · ${review.context.profile} · ${review.resolution ? "APPROVED" : "NEEDS REVIEW"}`,
    `Subject: ${review.receipt.subject_sha256}`,
    `MIDI: ${review.receipt.input.bytes} bytes · SHA-256 ${review.receipt.input.sha256}`,
    `Runner provenance: ${review.receipt.runner_provenance_sha256}`,
    `Required output roles: ${review.context.expectedRoles.join(", ")}`,
    `Classifier: ${review.receipt.classifier.name} ${review.receipt.classifier.version} · SHA-256 ${review.receipt.classifier.source_sha256}`,
    `Reason: ${review.receipt.classification.reason}`,
  ];
  for (const track of review.receipt.classification.tracks) {
    lines.push(
      "",
      `Track ${track.index}: ${JSON.stringify(track.name)}`,
      `  Notes: ${track.note_count}`,
      `  Channels (zero-based): ${track.channels.join(", ") || "none"}`,
      `  Programs (zero-based): ${track.programs.join(", ") || "none"}`,
      `  Deterministic role: ${track.assigned_role ?? "unresolved"}`,
      `  Allowed manual roles: ${track.candidates.join(", ") || "none (cannot resolve safely)"}`,
      ...track.evidence.map((evidence) => `  Evidence: ${JSON.stringify(evidence)}`),
    );
  }
  if (review.resolution) {
    lines.push(
      "",
      `Reviewed by ${JSON.stringify(review.resolution.reviewed_by)} at ${review.resolution.reviewed_at}`,
      ...review.resolution.assignments.map(
        (assignment) => `  Track ${assignment.track_index} → ${assignment.assigned_role}`,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}
