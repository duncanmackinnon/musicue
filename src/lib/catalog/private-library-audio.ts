import { createHash } from "node:crypto";

import { z } from "zod";

import { privateLibraryInventorySourceSchema } from "@/lib/catalog/private-library-inventory";
import {
  privateLibrarySeparatedArrangementSchema,
  privateLibrarySeparationCheckpointSchema,
  type PrivateLibrarySeparationCheckpoint,
} from "@/lib/catalog/private-library-separation";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const pathSegmentSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const visibleString = (maximum: number) => z.string().min(1).max(maximum).refine(
  (value) => value.trim().length > 0,
  "A visible value is required.",
);

export const privateLibraryAudioPipelineKindSchema = z.enum([
  "SOURCE_SEPARATION",
  "SYMBOLIC_RECREATION",
]);

const progressiveMixSchema = z.object({
  revealedStems: z.number().int().min(1).max(6),
  peak: z.number().finite().nonnegative(),
  peakDbfs: z.number().finite(),
  rms: z.number().finite().nonnegative(),
  rmsDbfs: z.number().finite(),
}).strict();

const renderedStemSchema = z.object({
  slot: z.number().int().min(1).max(6),
  role: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u),
  instrument: visibleString(100),
  label: visibleString(160),
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.wav$/u),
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
}).strict().superRefine((stem, context) => {
  if (stem.relativePath.includes("\\") || stem.relativePath.startsWith("/")) {
    context.addIssue({
      code: "custom",
      path: ["relativePath"],
      message: "Rendered audio paths must be safe relative POSIX paths.",
    });
    return;
  }
  const segments = stem.relativePath.split("/");
  if (segments.length < 3 || segments.some((segment) => !pathSegmentSchema.safeParse(segment).success)) {
    context.addIssue({
      code: "custom",
      path: ["relativePath"],
      message: "Rendered audio paths must contain only safe non-traversing segments.",
    });
  }
  if (segments.at(-1) !== stem.fileName) {
    context.addIssue({
      code: "custom",
      path: ["fileName"],
      message: "The file name must equal the final relative-path segment.",
    });
  }
  if (stem.storageKey !== `private/${stem.relativePath}`) {
    context.addIssue({
      code: "custom",
      path: ["storageKey"],
      message: "The storage key must be the private prefix plus the relative path.",
    });
  }
});

export const privateLibraryRenderedArrangementSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  durationSeconds: z.literal(24),
  commonMixGain: z.number().finite().positive(),
  limiterCeilingDbfs: z.number().finite(),
  progressiveMixes: z.array(progressiveMixSchema).min(2).max(6),
  source: z.object({
    fileName: z.string().min(1),
    sha256: sha256Schema,
    bytes: z.number().int().positive(),
    excerptStartSeconds: z.number().finite().nonnegative(),
    excerptDurationSeconds: z.literal(24),
  }).strict(),
  stems: z.array(renderedStemSchema).min(2).max(6),
}).strict().superRefine((arrangement, context) => {
  const storageKeys = new Set<string>();
  arrangement.stems.forEach((stem, index) => {
    if (stem.slot !== index + 1) {
      context.addIssue({
        code: "custom",
        path: ["stems", index, "slot"],
        message: "Rendered stems must use contiguous slots starting at one.",
      });
    }
    if (storageKeys.has(stem.storageKey)) {
      context.addIssue({
        code: "custom",
        path: ["stems", index, "storageKey"],
        message: "Rendered stems must use unique immutable storage keys.",
      });
    }
    storageKeys.add(stem.storageKey);
  });
  if (arrangement.progressiveMixes.length !== arrangement.stems.length) {
    context.addIssue({
      code: "custom",
      path: ["progressiveMixes"],
      message: "Every rendered stem must have one progressive-mix analysis.",
    });
  }
  arrangement.progressiveMixes.forEach((mix, index) => {
    if (mix.revealedStems !== index + 1) {
      context.addIssue({
        code: "custom",
        path: ["progressiveMixes", index, "revealedStems"],
        message: "Progressive mixes must describe the contiguous revealed prefix.",
      });
    }
  });
});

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

const meaningfulRolePolicySchema = z.object({
  version: z.literal(2),
  absoluteMinimumRmsDbfs: z.number().finite(),
  maximumBelowStrongestRmsDb: z.number().finite().positive(),
  strongestRmsDbfs: z.number().finite(),
  includedRoles: z.array(z.enum(["drums", "bass", "other", "vocals"])).min(2).max(4),
}).strict();

const checkpointBaseShape = {
  schemaVersion: z.literal(2),
  youtubeVideoId: youtubeVideoIdSchema,
  inputFingerprint: sha256Schema,
  outputFingerprint: sha256Schema,
  source: privateLibraryInventorySourceSchema,
  completedAt: z.string().datetime({ offset: true }),
  arrangement: privateLibraryRenderedArrangementSchema,
};

const sourceSeparationCheckpointSchema = z.object({
  ...checkpointBaseShape,
  pipelineKind: z.literal("SOURCE_SEPARATION"),
  sourceSeparation: z.object({
    separation: separationMetadataSchema,
    reconstruction: z.object({
      correlation: z.number().finite().min(0.85).max(1.000_001),
      relativeErrorDb: z.number().finite(),
    }).strict(),
    meaningfulRolePolicy: meaningfulRolePolicySchema.optional(),
    adaptedFromSchemaVersion: z.literal(1).optional(),
  }).strict(),
}).strict();

const providerIdentitySchema = z.object({
  id: visibleString(100),
  version: visibleString(100),
  model: visibleString(200),
  settingsFingerprint: sha256Schema,
}).strict();

const symbolicRecreationCheckpointSchema = z.object({
  ...checkpointBaseShape,
  pipelineKind: z.literal("SYMBOLIC_RECREATION"),
  symbolicRecreation: z.object({
    transcription: providerIdentitySchema,
    symbolicArtifact: z.object({
      format: z.enum(["STANDARD_MIDI_FILE_TYPE_1", "MUSICUE_SYMBOLIC_IR_V1"]),
      sha256: sha256Schema,
      bytes: z.number().int().positive(),
      trackCount: z.number().int().min(1).max(128),
      noteCount: z.number().int().positive(),
    }).strict(),
    renderer: z.object({
      engine: visibleString(100),
      version: visibleString(100),
      instrumentLibrary: visibleString(200),
      instrumentLibraryFingerprint: sha256Schema,
      settingsFingerprint: sha256Schema,
    }).strict(),
    evaluation: z.object({
      evaluator: visibleString(100),
      version: visibleString(100),
      timingAlignment: z.number().finite().min(0).max(1),
      pitchAgreement: z.number().finite().min(0).max(1),
      harmonicAgreement: z.number().finite().min(0).max(1),
    }).strict(),
  }).strict(),
}).strict();

export const privateLibraryAudioCheckpointV2Schema = z.discriminatedUnion(
  "pipelineKind",
  [sourceSeparationCheckpointSchema, symbolicRecreationCheckpointSchema],
).superRefine((checkpoint, context) => {
  if (
    checkpoint.source.sha256 !== checkpoint.arrangement.source.sha256
    || checkpoint.source.bytes !== checkpoint.arrangement.source.bytes
  ) {
    context.addIssue({
      code: "custom",
      path: ["arrangement", "source"],
      message: "The rendered arrangement must remain bound to the inventoried source bytes.",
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
      message: "The rendered arrangement must use the inventoried excerpt boundary.",
    });
  }
  const expectedOutputFingerprint = hashPrivateLibraryAudioOutput(
    checkpoint.arrangement,
  );
  if (checkpoint.outputFingerprint !== expectedOutputFingerprint) {
    context.addIssue({
      code: "custom",
      path: ["outputFingerprint"],
      message: "The output fingerprint does not match the rendered arrangement.",
    });
  }
  if (checkpoint.pipelineKind === "SOURCE_SEPARATION") {
    const legacyShape = {
      ...checkpoint.arrangement,
      separation: checkpoint.sourceSeparation.separation,
      reconstruction: checkpoint.sourceSeparation.reconstruction,
      ...(checkpoint.sourceSeparation.meaningfulRolePolicy
        ? { meaningfulRolePolicy: checkpoint.sourceSeparation.meaningfulRolePolicy }
        : {}),
    };
    const result = privateLibrarySeparatedArrangementSchema.safeParse(legacyShape);
    if (!result.success) {
      context.addIssue({
        code: "custom",
        path: ["sourceSeparation"],
        message: "Source-separation checkpoints must preserve the canonical separated-layer contract.",
      });
    }
  }
});

export type PrivateLibraryRenderedArrangement = z.infer<
  typeof privateLibraryRenderedArrangementSchema
>;
export type PrivateLibraryAudioCheckpointV2 = z.infer<
  typeof privateLibraryAudioCheckpointV2Schema
>;
export type PrivateLibraryAudioPipelineKind = z.infer<
  typeof privateLibraryAudioPipelineKindSchema
>;

function hashPrivateLibraryAudioOutput(
  arrangement: PrivateLibraryRenderedArrangement,
): string {
  return createHash("sha256")
    .update("musicue-private-rendered-audio-output-v1\0", "utf8")
    .update(JSON.stringify(arrangement), "utf8")
    .digest("hex");
}

/**
 * Binds every field that can change the immutable rendered game layers. This
 * is deliberately separate from a producer's input/settings fingerprint.
 */
export function privateLibraryAudioOutputFingerprint(
  arrangement: PrivateLibraryRenderedArrangement,
): string {
  const parsed = privateLibraryRenderedArrangementSchema.parse(arrangement);
  return hashPrivateLibraryAudioOutput(parsed);
}

/**
 * Normalizes an existing v1 Demucs checkpoint without changing its legacy
 * identity or dropping any source, separation, reconstruction, mix, or stem
 * metadata. `toPrivateLibrarySeparationCheckpointV1` is its exact inverse.
 */
export function adaptPrivateLibrarySeparationCheckpointV1(
  input: PrivateLibrarySeparationCheckpoint,
): PrivateLibraryAudioCheckpointV2 {
  const checkpoint = privateLibrarySeparationCheckpointSchema.parse(input);
  const {
    separation,
    reconstruction,
    meaningfulRolePolicy,
    ...arrangement
  } = checkpoint.arrangement;
  return privateLibraryAudioCheckpointV2Schema.parse({
    schemaVersion: 2,
    pipelineKind: "SOURCE_SEPARATION",
    youtubeVideoId: checkpoint.youtubeVideoId,
    inputFingerprint: checkpoint.inputFingerprint,
    outputFingerprint: privateLibraryAudioOutputFingerprint(arrangement),
    source: checkpoint.source,
    completedAt: checkpoint.completedAt,
    arrangement,
    sourceSeparation: {
      separation,
      reconstruction,
      ...(meaningfulRolePolicy ? { meaningfulRolePolicy } : {}),
      adaptedFromSchemaVersion: 1,
    },
  });
}

export function toPrivateLibrarySeparationCheckpointV1(
  input: PrivateLibraryAudioCheckpointV2,
): PrivateLibrarySeparationCheckpoint {
  const checkpoint = privateLibraryAudioCheckpointV2Schema.parse(input);
  if (checkpoint.pipelineKind !== "SOURCE_SEPARATION") {
    throw new Error("Only source-separation checkpoints can be converted to schema v1.");
  }
  return privateLibrarySeparationCheckpointSchema.parse({
    schemaVersion: 1,
    youtubeVideoId: checkpoint.youtubeVideoId,
    inputFingerprint: checkpoint.inputFingerprint,
    source: checkpoint.source,
    completedAt: checkpoint.completedAt,
    arrangement: {
      ...checkpoint.arrangement,
      separation: checkpoint.sourceSeparation.separation,
      reconstruction: checkpoint.sourceSeparation.reconstruction,
      ...(checkpoint.sourceSeparation.meaningfulRolePolicy
        ? { meaningfulRolePolicy: checkpoint.sourceSeparation.meaningfulRolePolicy }
        : {}),
    },
  });
}
