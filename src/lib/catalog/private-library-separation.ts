import { createHash } from "node:crypto";

import { z } from "zod";

import { privateLibraryInventorySourceSchema } from "@/lib/catalog/private-library-inventory";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);

const separationMetadataSchema = z.object({
  engine: z.enum(["demucs", "test", "external"]),
  version: z.string().min(1),
  model: z.string().min(1),
  device: z.string().min(1),
  segmentSeconds: z.number().positive(),
  overlap: z.number().min(0).lt(1),
  shifts: z.number().int().min(0),
  contextSeconds: z.number().min(0),
  runtime: z.object({
    torchVersion: z.string().nullable(),
    sampleRate: z.number().int().positive(),
  }).strict(),
}).strict();

const separatedStemSchema = z.object({
  slot: z.number().int().min(1).max(6),
  role: z.enum(["drums", "bass", "other", "vocals"]),
  instrument: z.string().min(1),
  label: z.string().min(1),
  fileName: z.string().min(1),
  relativePath: z.string().min(1),
  storageKey: z.string().min(1),
  sha256: sha256Schema,
  bytes: z.number().int().positive(),
  sampleRate: z.literal(44_100),
  channels: z.literal(2),
  bitsPerSample: z.literal(24),
  frameCount: z.literal(44_100 * 24),
  durationSeconds: z.literal(24),
  peakDbfs: z.number().finite(),
  rmsDbfs: z.number().finite(),
  dcOffset: z.number().finite(),
  crestFactor: z.number().finite(),
  stereoDifferenceRms: z.number().finite(),
  waveformPeaks: z.array(z.number().finite().min(0).max(1)).min(1),
}).strict();

export const privateLibrarySeparatedArrangementSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  durationSeconds: z.literal(24),
  commonMixGain: z.number().finite().positive(),
  limiterCeilingDbfs: z.number().finite(),
  progressiveMixes: z.array(z.object({
    revealedStems: z.number().int().min(1).max(6),
    peak: z.number().finite().nonnegative(),
    peakDbfs: z.number().finite(),
    rms: z.number().finite().nonnegative(),
    rmsDbfs: z.number().finite(),
  }).strict()).min(2).max(6),
  source: z.object({
    fileName: z.string().min(1),
    sha256: sha256Schema,
    bytes: z.number().int().positive(),
    excerptStartSeconds: z.number().finite().nonnegative(),
    excerptDurationSeconds: z.literal(24),
  }).strict(),
  separation: separationMetadataSchema,
  reconstruction: z.object({
    correlation: z.number().finite().min(0.85).max(1.000_001),
    relativeErrorDb: z.number().finite(),
  }).strict(),
  // Optional only for checkpoint compatibility while the already-running
  // local separation job finishes. Every newly generated or reconciled
  // checkpoint writes this policy explicitly.
  meaningfulRolePolicy: z.object({
    version: z.literal(2),
    absoluteMinimumRmsDbfs: z.number().finite(),
    maximumBelowStrongestRmsDb: z.number().finite().positive(),
    strongestRmsDbfs: z.number().finite(),
    includedRoles: z.array(z.enum(["drums", "bass", "other", "vocals"])).min(2).max(4),
  }).strict().optional(),
  stems: z.array(separatedStemSchema).min(2).max(4),
}).strict().superRefine((arrangement, context) => {
  const expectedRoles = ["drums", "bass", "other", "vocals"] as const;
  let previousRoleIndex = -1;
  arrangement.stems.forEach((stem, index) => {
    const roleIndex = expectedRoles.indexOf(stem.role);
    if (stem.slot !== index + 1 || roleIndex <= previousRoleIndex) {
      context.addIssue({
        code: "custom",
        path: ["stems", index],
        message: "Separated stems must be contiguous and keep canonical role order without duplicates.",
      });
    }
    previousRoleIndex = roleIndex;
  });
  if (arrangement.progressiveMixes.length !== arrangement.stems.length) {
    context.addIssue({
      code: "custom",
      path: ["progressiveMixes"],
      message: "Each available stem must have exactly one progressive mix analysis.",
    });
  }
  arrangement.progressiveMixes.forEach((mix, index) => {
    if (mix.revealedStems !== index + 1) {
      context.addIssue({
        code: "custom",
        path: ["progressiveMixes", index, "revealedStems"],
        message: "Progressive mix analyses must reveal the contiguous available prefix.",
      });
    }
  });
  if (arrangement.meaningfulRolePolicy) {
    const includedRoles = arrangement.stems.map((stem) => stem.role);
    if (
      arrangement.meaningfulRolePolicy.includedRoles.length !== includedRoles.length
      || arrangement.meaningfulRolePolicy.includedRoles.some(
        (role, index) => role !== includedRoles[index],
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["meaningfulRolePolicy", "includedRoles"],
        message: "Meaningful-role policy must name the exact playable stem roles.",
      });
    }
  }
});

export const privateLibrarySeparationCheckpointSchema = z.object({
  schemaVersion: z.literal(1),
  youtubeVideoId: youtubeVideoIdSchema,
  inputFingerprint: sha256Schema,
  source: privateLibraryInventorySourceSchema,
  completedAt: z.string().datetime({ offset: true }),
  arrangement: privateLibrarySeparatedArrangementSchema,
}).strict().superRefine((checkpoint, context) => {
  if (checkpoint.source.sha256 !== checkpoint.arrangement.source.sha256) {
    context.addIssue({
      code: "custom",
      path: ["arrangement", "source", "sha256"],
      message: "The arrangement must remain bound to the inventoried source hash.",
    });
  }
  if (
    Math.abs(
      checkpoint.source.excerptStartSeconds
        - checkpoint.arrangement.source.excerptStartSeconds,
    ) > 1 / 44_100
  ) {
    context.addIssue({
      code: "custom",
      path: ["arrangement", "source", "excerptStartSeconds"],
      message: "The arrangement excerpt must match the inventoried excerpt.",
    });
  }
});

export type PrivateLibrarySeparationCheckpoint = z.infer<
  typeof privateLibrarySeparationCheckpointSchema
>;

export type PrivateLibrarySeparationSettings = {
  generatorVersion: number;
  durationSeconds: number;
  sampleRate: number;
  model: string;
  device: string;
  segmentSeconds: number;
  overlap: number;
  shifts: number;
  contextSeconds: number;
  roles: readonly string[];
};

export function privateLibraryTechnicalSlug(videoId: string): string {
  const parsed = youtubeVideoIdSchema.parse(videoId);
  return `youtube-${createHash("sha256").update(parsed, "utf8").digest("hex").slice(0, 24)}`;
}

export function privateLibrarySeparationInputFingerprint(input: {
  youtubeVideoId: string;
  sourceSha256: string;
  excerptStartSeconds: number;
  settings: PrivateLibrarySeparationSettings;
}): string {
  youtubeVideoIdSchema.parse(input.youtubeVideoId);
  sha256Schema.parse(input.sourceSha256);
  return createHash("sha256")
    .update("musicue-private-separation-input-v1\0", "utf8")
    .update(JSON.stringify({
      youtubeVideoId: input.youtubeVideoId,
      sourceSha256: input.sourceSha256,
      excerptStartFrame: Math.round(
        input.excerptStartSeconds * input.settings.sampleRate,
      ),
      ...input.settings,
    }), "utf8")
    .digest("hex");
}
