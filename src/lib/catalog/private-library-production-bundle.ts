import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { genericPrivateLibraryHints } from "@/lib/catalog/private-library-seed";
import { privateLibraryInventorySchema } from "@/lib/catalog/private-library-inventory";
import {
  buildExactPrivateLibraryReviews,
  isAutomaticExactPrivateLibraryReview,
} from "@/lib/catalog/private-library-auto-review";
import { privateLibraryIdentitySuggestionsSchema } from "@/lib/catalog/private-library-identity-suggestions";
import { privateLibraryMusicBrainzEvidenceSchema } from "@/lib/catalog/private-library-musicbrainz-evidence";
import {
  midiClassificationReceiptSchema,
  midiClassificationResolutionSchema,
  symbolicRunnerProvenanceFingerprint,
} from "@/lib/catalog/private-library-midi-classification-review";
import {
  catalogueReviewEvidenceStatus,
} from "@/lib/catalog/private-library-review-evidence";
import {
  multipassRunnerReceiptSchema,
  renderReceiptSchema,
  verifySymbolicRenderOutput,
} from "@/lib/catalog/private-library-symbolic-multipass";
import {
  hybridRunnerReceiptSchema,
  symbolicRecreationInputFingerprint,
  symbolicRecreationManifestSchema,
} from "@/lib/catalog/private-library-symbolic-recreation";
import {
  reviewedYouTubeCorpusFileSchema,
  reviewedCatalogueApprovalFingerprint,
  manualCatalogueEvidenceBindingSchema,
  type ReviewedYouTubeCorpusRecord,
  youtubeApprovalFingerprint,
} from "@/lib/catalog/youtube-corpus";
import { rightsPermitPublicAccess } from "@/lib/catalog/publication";
import { privateLibraryYouTubeEvidenceSchema } from "@/lib/server/private-library-youtube-evidence";
import { inspectPcmWav } from "@/lib/server/wav";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const videoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const isoTimestampSchema = z.string().datetime({ offset: true });
const visibleString = (maximum: number) => z.string().trim().min(1).max(maximum);
const httpUrlSchema = z.url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "URL must use HTTP or HTTPS.");
const safeRelativePathSchema = z.string().min(1).max(1_024).refine((value) => {
  if (
    value.includes("\\")
    || value.includes(":")
    || value.includes("\0")
    || value.startsWith("/")
    || /^[A-Za-z]:/u.test(value)
  ) return false;
  return value.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}, "Bundle paths must be safe relative POSIX paths.");

/**
 * Supply-chain facts for the exact renderer installation accepted at the
 * production-bundle boundary. Keep these in lockstep with setup-renderer.ps1
 * and the renderer's checked constants. The SoundFont license is deliberately
 * not guessed: its publication terms still need an operator review.
 */
export const PRODUCTION_RENDERER_PROVENANCE = {
  fluidsynth: {
    version: "2.6.0",
    distributionUrl:
      "https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.0/fluidsynth-v2.6.0-win10-x64-cpp11.zip",
    archiveSha256: "817262deacaa748edb3af6731dffe1766b00146790becfccc949a9f701e76681",
    executableSha256: "08c72384a47f67b0c5be9ee8c88b1f0b6afe39a8217ed2adb83a88b41c051632",
  },
  soundfont: {
    name: "MuseScore_General.sf2",
    sourceUrl:
      "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2",
    sha256: "ee51d2c4b1525e70f19a45909c4fd7a2e26d91d115fa89dbf5a6bc413d8b9bf3",
    licenseIdentifier: null,
    licenseReviewRequired: true,
  },
} as const;

export const PRODUCTION_TOOLCHAIN_ACKNOWLEDGEMENT =
  "I reviewed the recorded CC-BY-NC-4.0 identifier and will limit this import to noncommercial draft staging; this is not public-use authorization.";

export const productionToolchainAcknowledgementSchema = z.object({
  schemaVersion: z.literal(1),
  scope: z.literal("NONCOMMERCIAL_DRAFT_STAGING_ONLY"),
  reviewedAt: isoTimestampSchema,
  reviewedBy: visibleString(200),
  acknowledgement: z.literal(PRODUCTION_TOOLCHAIN_ACKNOWLEDGEMENT),
  model: z.object({
    family: z.literal("MuScriptor"),
    recordedLicenseIdentifier: z.literal("CC-BY-NC-4.0"),
    noncommercialRestrictionAcknowledged: z.literal(true),
  }).strict(),
  renderer: z.object({
    fluidsynthVersion: z.literal(PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version),
    fluidsynthDistributionUrl: z.literal(
      PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
    ),
    fluidsynthArchiveSha256: z.literal(
      PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
    ),
    fluidsynthExecutableSha256: z.literal(
      PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256,
    ),
    soundfontName: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.name),
    soundfontSourceUrl: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl),
    soundfontSha256: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256),
    soundfontLicenseIdentifier: z.null(),
    soundfontLicenseReviewPending: z.literal(true),
  }).strict(),
  publicUseAuthorized: z.literal(false),
  legalConclusionRecorded: z.literal(false),
}).strict();

export type ProductionToolchainAcknowledgement = z.infer<
  typeof productionToolchainAcknowledgementSchema
>;

function productionToolchainAcknowledgementFingerprint(
  acknowledgement: ProductionToolchainAcknowledgement,
): string {
  return hashJson("musicue-production-toolchain-acknowledgement-v1", acknowledgement);
}

function hashJson(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\0`, "utf8")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function reviewedRecreationArtifactFingerprint(input: {
  youtubeVideoId: string;
  recreationInputFingerprint: string;
  execution: "HYBRID" | "SMALL_FALLBACK";
  sourceSha256: string;
  orchestrationSha256: string;
  runnerReceiptSha256: string;
  midiSha256: string;
  renderReceiptSha256: string;
  manualClassification?: {
    classificationReceiptSha256: string;
    resolutionSha256: string;
  };
  stems: Array<{ slot: number; role: string; bytes: number; sha256: string }>;
}): string {
  return hashJson("musicue-reviewed-recreation-artifact-v1", input);
}

async function sha256File(filePath: string): Promise<{ bytes: number; sha256: string }> {
  const payload = await readFile(filePath);
  return {
    bytes: payload.byteLength,
    sha256: createHash("sha256").update(payload).digest("hex"),
  };
}

async function readJson(filePath: string): Promise<{ bytes: Buffer; value: unknown }> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Required file is missing: ${filePath}`);
    }
    throw error;
  }
  try {
    return { bytes, value: JSON.parse(bytes.toString("utf8")) as unknown };
  } catch (error) {
    throw new Error(`Invalid JSON: ${filePath}`, { cause: error });
  }
}

async function optionalJson(filePath: string): Promise<{ bytes: Buffer; value: unknown } | null> {
  try {
    return await readJson(filePath);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Required file is missing:")) return null;
    throw error;
  }
}

const audioReviewBaseSchema = z.object({
  youtubeVideoId: videoIdSchema,
  artifactFingerprint: sha256Schema,
  reviewedAt: isoTimestampSchema,
  reviewedBy: visibleString(200),
});

const approvedAudioReviewSchema = audioReviewBaseSchema.extend({
  decision: z.literal("APPROVED"),
  progressivePlaybackReviewed: z.literal(true),
  synchronizationConfirmed: z.literal(true),
  note: z.string().trim().min(1).max(2_000).optional(),
}).strict();

const rejectedAudioReviewSchema = audioReviewBaseSchema.extend({
  decision: z.literal("REJECTED"),
  reason: visibleString(2_000),
}).strict();

export const productionAudioReviewRecordSchema = z.discriminatedUnion("decision", [
  approvedAudioReviewSchema,
  rejectedAudioReviewSchema,
]);

export const productionAudioReviewFileSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(productionAudioReviewRecordSchema),
}).strict().superRefine((file, context) => {
  const seen = new Set<string>();
  file.records.forEach((record, index) => {
    const key = `${record.youtubeVideoId}\0${record.artifactFingerprint}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["records", index],
        message: "An artifact may have only one audio-review decision.",
      });
    }
    seen.add(key);
  });
});

export type ProductionAudioReviewFile = z.infer<typeof productionAudioReviewFileSchema>;

const rightsBaseShape = {
  sourceUrl: httpUrlSchema.optional(),
  sourceLabel: visibleString(500).optional(),
  jurisdiction: visibleString(200).optional(),
  creatorOwner: visibleString(500).optional(),
  arranger: visibleString(500).optional(),
  rationale: visibleString(4_000).optional(),
  licensor: visibleString(500).optional(),
  evidence: visibleString(8_000).optional(),
  validFrom: isoTimestampSchema.optional(),
  validUntil: isoTimestampSchema.optional(),
};

export const productionRightsSchema = z.discriminatedUnion("status", [
  z.object({ ...rightsBaseShape, status: z.literal("ORIGINAL"), creatorOwner: visibleString(500) }).strict(),
  z.object({
    ...rightsBaseShape,
    status: z.literal("PUBLIC_DOMAIN"),
    sourceUrl: httpUrlSchema,
    jurisdiction: visibleString(200),
    arranger: visibleString(500),
    rationale: visibleString(4_000),
  }).strict(),
  z.object({
    ...rightsBaseShape,
    status: z.literal("LICENSED"),
    licensor: visibleString(500),
    evidence: visibleString(8_000),
    validUntil: isoTimestampSchema,
  }).strict(),
  z.object({ ...rightsBaseShape, status: z.literal("INTERNAL_TESTING") }).strict(),
  z.object({ ...rightsBaseShape, status: z.literal("RIGHTS_UNKNOWN") }).strict(),
]);

export const productionRightsFileSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(z.object({
    youtubeVideoId: videoIdSchema,
    catalogueApprovalFingerprint: sha256Schema,
    rights: productionRightsSchema,
  }).strict()),
}).strict().superRefine((file, context) => {
  const seen = new Set<string>();
  file.records.forEach((record, index) => {
    const key = `${record.youtubeVideoId}\0${record.catalogueApprovalFingerprint}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["records", index],
        message: "A reviewed catalogue identity may have only one rights record.",
      });
    }
    seen.add(key);
  });
});

export type ProductionRights = z.infer<typeof productionRightsSchema>;

const productionPolicySchema = z.object({
  intent: z.literal("DRAFT_IMPORT_ONLY"),
  arrangementStatus: z.literal("DRAFT"),
  revisionPublishedAt: z.null(),
  mediaQuarantined: z.literal(true),
  createDailyPuzzle: z.literal(false),
  createPackItems: z.literal(false),
  requireLiveYouTubeRefresh: z.literal(true),
  requireAdminSynchronizationConfirmation: z.literal(true),
  requireAdminPublicationValidation: z.literal(true),
  toolchainLicenseReviewRequired: z.literal(true),
  toolchainPublicationClearanceRecorded: z.literal(false),
}).strict();

const artifactFileSchema = z.object({
  bundlePath: safeRelativePathSchema,
  bytes: z.number().int().positive().safe(),
  sha256: sha256Schema,
}).strict();

const sourceArtifactDigestSchema = artifactFileSchema.omit({ bundlePath: true });

const manualClassificationProvenanceSchema = z.object({
  classificationReceipt: sourceArtifactDigestSchema,
  resolution: sourceArtifactDigestSchema,
  subjectSha256: sha256Schema,
  midiSha256: sha256Schema,
  runnerProvenanceSha256: sha256Schema,
  classifier: z.object({
    name: z.literal("musicue-midi-role-classifier"),
    version: visibleString(100),
    sourceSha256: sha256Schema,
  }).strict(),
  reviewedAt: isoTimestampSchema,
  reviewedBy: visibleString(200),
  assignments: z.array(z.object({
    trackIndex: z.number().int().nonnegative().safe(),
    assignedRole: z.enum(["drums", "bass", "accompaniment", "lead"]),
  }).strict()).min(1),
}).strict().superRefine((evidence, context) => {
  const indexes = evidence.assignments.map((assignment) => assignment.trackIndex);
  if (JSON.stringify(indexes) !== JSON.stringify([...new Set(indexes)].sort((a, b) => a - b))) {
    context.addIssue({
      code: "custom",
      path: ["assignments"],
      message: "Manual classification assignments must be sorted and unique.",
    });
  }
});

const muscriptorModelProvenanceSchema = z.object({
  repository: visibleString(300),
  repositoryUrl: httpUrlSchema,
  variant: z.enum(["small", "medium"]),
  license: z.literal("CC-BY-NC-4.0"),
  weightsSha256: sha256Schema,
  publicationClearanceRecorded: z.literal(false),
}).strict().superRefine((model, context) => {
  if (model.repositoryUrl !== `https://huggingface.co/${model.repository}`) {
    context.addIssue({
      code: "custom",
      path: ["repositoryUrl"],
      message: "Model repository URL does not match its recorded repository.",
    });
  }
});

const percussionModelProvenanceSchema = z.object({
  repository: z.literal("Music-and-Culture-Technology-Lab/omnizart"),
  repositoryUrl: z.literal("https://github.com/Music-and-Culture-Technology-Lab/omnizart"),
  variant: z.literal("drum_keras"),
  license: z.literal("MIT"),
  licenseScope: z.literal("CODE_ONLY"),
  checkpointLicenseIdentifier: z.null(),
  checkpointLicenseReviewRequired: z.literal(true),
  weightsSha256: z.literal("9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464"),
  codeCommit: z.literal("bcd8cb44d4da66ce87df10b6abee5c35a8cc2886"),
  releaseTag: z.literal("checkpoints-20211001"),
  adapterSha256: sha256Schema,
  mappingProfile: z.literal("omnizart-three-class-gm-v1"),
  publicationClearanceRecorded: z.literal(false),
}).strict();

const vocalModelProvenanceSchema = z.object({
  repository: z.literal("spotify/basic-pitch"),
  repositoryUrl: z.literal("https://github.com/spotify/basic-pitch"),
  variant: z.literal("ICASSP_2022_ONNX"),
  license: z.literal("Apache-2.0"),
  licenseScope: z.literal("CODE_AND_BUNDLED_MODEL"),
  weightsSha256: z.literal("2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"),
  codeCommit: z.literal("9991303bba609a3b93089d13ec80d1d495083596"),
  releaseTag: z.literal("v0.4.0"),
  distributionSha256: z.literal("738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0"),
  adapterSha256: sha256Schema,
  settingsSha256: z.literal("b36c0030245db1cfc29ff0a7ba04243c6bcb474508363081cc6ef0467bdf69cd"),
  mappingProfile: z.literal("basic-pitch-direct-note-events-to-gm-voice-v1"),
  runtime: z.literal("ONNX_CPU"),
  attributionRequired: z.literal(true),
  publicationClearanceRecorded: z.literal(false),
}).strict();

const modelProvenanceSchema = z.union([
  muscriptorModelProvenanceSchema,
  percussionModelProvenanceSchema,
  vocalModelProvenanceSchema,
]);

const bundleStemSchema = artifactFileSchema.extend({
  assetId: z.string().regex(/^asset-[a-f\d]{32}$/u),
  slot: z.number().int().min(1).max(6),
  role: z.enum(["drums", "bass", "accompaniment", "lead"]),
  instrument: visibleString(160),
  label: visibleString(160),
  contentType: z.literal("audio/wav"),
  sampleRate: z.literal(44_100),
  channels: z.literal(2),
  bitsPerSample: z.literal(24),
  frameCount: z.literal(44_100 * 24),
  durationMs: z.literal(24_000),
  waveformPeaks: z.array(z.number().finite().min(0).max(1)).min(1),
}).strict();

const bundleItemSchema = z.object({
  importKey: z.string().regex(/^youtube-[a-f\d]{32}$/u),
  youtubeVideoId: videoIdSchema,
  catalogueApprovalFingerprint: sha256Schema,
  catalogue: z.object({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    title: visibleString(200),
    artist: visibleString(200),
    album: visibleString(200).nullable(),
    releaseYear: z.number().int().min(1000).max(3000),
    releaseYearEvidenceUrl: httpUrlSchema,
    titleAliases: z.array(visibleString(200)).max(30),
    artistAliases: z.array(visibleString(200)).max(30),
    genres: z.array(visibleString(64)).min(1).max(10),
    difficulty: z.enum(["EASY", "MEDIUM", "HARD"]),
    evidenceBinding: manualCatalogueEvidenceBindingSchema.nullable(),
    youtube: z.object({
      videoId: videoIdSchema,
      reviewedVideoTitle: visibleString(1_000),
      reviewedChannelId: visibleString(200),
      viewCount: z.null(),
      viewsVerified: z.literal(false),
      refreshRequired: z.literal(true),
    }).strict(),
  }).strict(),
  rights: productionRightsSchema,
  arrangement: z.object({
    status: z.literal("DRAFT"),
    durationMs: z.literal(24_000),
    sampleRate: z.literal(44_100),
    synchronizationConfirmedAt: z.null(),
    publishedAt: z.null(),
    hints: z.array(z.object({
      position: z.number().int().min(1).max(6),
      type: z.enum(["ERA", "FACT"]),
      content: visibleString(500),
      penalty: z.number().int().nonnegative(),
    }).strict()).min(3).max(6),
    stems: z.array(bundleStemSchema).min(2).max(6),
  }).strict(),
  provenance: z.object({
    artifactFingerprint: sha256Schema,
    recreationInputFingerprint: sha256Schema,
    profile: z.literal("hybrid"),
    execution: z.enum(["HYBRID", "SMALL_FALLBACK"]),
    completedAt: isoTimestampSchema,
    audioReviewedAt: isoTimestampSchema,
    audioReviewedBy: visibleString(200),
    sourceSha256: sha256Schema,
    orchestration: sourceArtifactDigestSchema,
    runnerReceipt: sourceArtifactDigestSchema,
    midi: artifactFileSchema,
    renderReceipt: sourceArtifactDigestSchema,
    manualClassification: manualClassificationProvenanceSchema.nullable(),
    models: z.array(modelProvenanceSchema).min(1).max(4),
    toolchainAcknowledgement: productionToolchainAcknowledgementSchema,
    renderer: z.object({
      name: visibleString(200),
      version: visibleString(100),
      soundfont: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.name),
      soundfontSha256: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256),
      soundfontSourceUrl: z.literal(PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl),
      soundfontLicenseIdentifier: z.null(),
      soundfontLicenseReviewRequired: z.literal(true),
      fluidsynthVersion: z.literal(PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version),
      fluidsynthSha256: z.literal(
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256,
      ),
      fluidsynthDistributionUrl: z.literal(
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
      ),
      fluidsynthArchiveSha256: z.literal(
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
      ),
    }).strict(),
  }).strict(),
  knownPublicationBlockers: z.array(z.enum([
    "LIVE_YOUTUBE_REFRESH_REQUIRED",
    "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
    "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
    "RIGHTS_EVIDENCE_REQUIRED",
  ])).min(3).max(4),
}).strict().superRefine((item, context) => {
  if (item.catalogue.youtube.videoId !== item.youtubeVideoId) {
    context.addIssue({ code: "custom", path: ["catalogue", "youtube", "videoId"], message: "YouTube identity mismatch." });
  }
  const youtubeFingerprint = youtubeApprovalFingerprint({
    videoId: item.youtubeVideoId,
    videoTitle: item.catalogue.youtube.reviewedVideoTitle,
    channelId: item.catalogue.youtube.reviewedChannelId,
  });
  if (item.catalogueApprovalFingerprint !== reviewedCatalogueApprovalFingerprint({
    identity: {
      videoId: item.youtubeVideoId,
      videoTitle: item.catalogue.youtube.reviewedVideoTitle,
      channelId: item.catalogue.youtube.reviewedChannelId,
      approvalFingerprint: youtubeFingerprint,
    },
    evidenceBinding: item.catalogue.evidenceBinding,
    song: item.catalogue,
  })) {
    context.addIssue({
      code: "custom",
      path: ["catalogueApprovalFingerprint"],
      message: "Catalogue approval fingerprint does not match the reviewed video and canonical song metadata.",
    });
  }
  const slots = item.arrangement.stems.map((stem) => stem.slot);
  if (slots.some((slot, index) => slot !== index + 1)) {
    context.addIssue({ code: "custom", path: ["arrangement", "stems"], message: "Stem slots must be contiguous." });
  }
  const required = [
    "LIVE_YOUTUBE_REFRESH_REQUIRED",
    "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
    "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
  ];
  if (required.some((blocker) => !item.knownPublicationBlockers.includes(blocker as never))) {
    context.addIssue({
      code: "custom",
      path: ["knownPublicationBlockers"],
      message: "Every draft import must retain live-view, synchronization, and toolchain-license blockers.",
    });
  }
  const expectedArtifactFingerprint = reviewedRecreationArtifactFingerprint({
    youtubeVideoId: item.youtubeVideoId,
    recreationInputFingerprint: item.provenance.recreationInputFingerprint,
    execution: item.provenance.execution,
    sourceSha256: item.provenance.sourceSha256,
    orchestrationSha256: item.provenance.orchestration.sha256,
    runnerReceiptSha256: item.provenance.runnerReceipt.sha256,
    midiSha256: item.provenance.midi.sha256,
    renderReceiptSha256: item.provenance.renderReceipt.sha256,
    ...(item.provenance.manualClassification ? {
      manualClassification: {
        classificationReceiptSha256:
          item.provenance.manualClassification.classificationReceipt.sha256,
        resolutionSha256: item.provenance.manualClassification.resolution.sha256,
      },
    } : {}),
    stems: item.arrangement.stems.map((stem) => ({
      slot: stem.slot,
      role: stem.role,
      bytes: stem.bytes,
      sha256: stem.sha256,
    })),
  });
  if (item.provenance.artifactFingerprint !== expectedArtifactFingerprint) {
    context.addIssue({
      code: "custom",
      path: ["provenance", "artifactFingerprint"],
      message: "Artifact fingerprint does not match the normalized receipt, MIDI, and stem digests.",
    });
  }
  if (
    item.provenance.manualClassification
    && item.provenance.manualClassification.midiSha256 !== item.provenance.midi.sha256
  ) {
    context.addIssue({
      code: "custom",
      path: ["provenance", "manualClassification", "midiSha256"],
      message: "Manual classification provenance must bind the bundled MIDI.",
    });
  }
  if (
    item.provenance.manualClassification
    && new Date(item.provenance.manualClassification.reviewedAt).getTime()
      > new Date(item.provenance.completedAt).getTime()
  ) {
    context.addIssue({
      code: "custom",
      path: ["provenance", "manualClassification", "reviewedAt"],
      message: "Manual classification review cannot postdate recreation completion.",
    });
  }
});

const bundleCoreSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("MUSICUE_PRODUCTION_DRAFT_BUNDLE"),
  generatedAt: isoTimestampSchema,
  sourceInputs: z.object({
    inventorySha256: sha256Schema,
    reviewedCatalogueSha256: sha256Schema,
    audioReviewsSha256: sha256Schema,
    rightsSha256: sha256Schema.nullable(),
    automaticCatalogueEvidence: z.object({
      youtubeSha256: sha256Schema,
      identitySuggestionsSha256: sha256Schema,
      releaseEvidenceSha256: sha256Schema,
    }).strict().nullable(),
    manualCatalogueEvidence: z.object({
      youtubeSha256: sha256Schema,
      identitySuggestionsSha256: sha256Schema,
      releaseEvidenceSha256: sha256Schema,
    }).strict().nullable(),
    toolchainAcknowledgementFingerprint: sha256Schema.nullable(),
  }).strict(),
  policy: productionPolicySchema,
  items: z.array(bundleItemSchema).min(1),
  bundleId: sha256Schema,
});

type BundleCore = z.infer<typeof bundleCoreSchema>;

function productionBundleId(input: Pick<BundleCore, "sourceInputs" | "policy" | "items">): string {
  return hashJson("musicue-production-draft-bundle-content-v1", input);
}

function productionManifestFingerprint(input: BundleCore): string {
  return hashJson("musicue-production-draft-bundle-manifest-v1", input);
}

export const productionDraftBundleManifestSchema = bundleCoreSchema.extend({
  manifestFingerprint: sha256Schema,
}).strict().superRefine((manifest, context) => {
  const core: BundleCore = {
    schemaVersion: manifest.schemaVersion,
    kind: manifest.kind,
    generatedAt: manifest.generatedAt,
    sourceInputs: manifest.sourceInputs,
    policy: manifest.policy,
    items: manifest.items,
    bundleId: manifest.bundleId,
  };
  const expectedId = productionBundleId({
    sourceInputs: manifest.sourceInputs,
    policy: manifest.policy,
    items: manifest.items,
  });
  if (manifest.bundleId !== expectedId) {
    context.addIssue({ code: "custom", path: ["bundleId"], message: "Bundle ID does not match its content." });
  }
  if (manifest.manifestFingerprint !== productionManifestFingerprint(core)) {
    context.addIssue({ code: "custom", path: ["manifestFingerprint"], message: "Manifest fingerprint does not match its content." });
  }
  const videoIds = new Set<string>();
  const importKeys = new Set<string>();
  const bundlePaths = new Set<string>();
  const acknowledgementFingerprints = new Set<string>();
  manifest.items.forEach((item, itemIndex) => {
    if (videoIds.has(item.youtubeVideoId) || importKeys.has(item.importKey)) {
      context.addIssue({ code: "custom", path: ["items", itemIndex], message: "Bundle items must have unique identities." });
    }
    videoIds.add(item.youtubeVideoId);
    importKeys.add(item.importKey);
    acknowledgementFingerprints.add(
      productionToolchainAcknowledgementFingerprint(
        item.provenance.toolchainAcknowledgement,
      ),
    );
    if (
      new Date(item.provenance.toolchainAcknowledgement.reviewedAt).getTime()
        > new Date(manifest.generatedAt).getTime()
    ) {
      context.addIssue({
        code: "custom",
        path: ["items", itemIndex, "provenance", "toolchainAcknowledgement", "reviewedAt"],
        message: "Toolchain acknowledgement cannot postdate bundle generation.",
      });
    }
    const expectedBlockers = knownPublicationBlockers(item.rights, new Date(manifest.generatedAt));
    if (JSON.stringify(item.knownPublicationBlockers) !== JSON.stringify(expectedBlockers)) {
      context.addIssue({
        code: "custom",
        path: ["items", itemIndex, "knownPublicationBlockers"],
        message: "Publication blockers do not match the recorded rights and forced draft policy.",
      });
    }
    const files = [item.provenance.midi, ...item.arrangement.stems];
    files.forEach((file) => {
      if (bundlePaths.has(file.bundlePath)) {
        context.addIssue({ code: "custom", path: ["items", itemIndex], message: "Bundle file paths must be unique." });
      }
      bundlePaths.add(file.bundlePath);
    });
  });
  if (
    acknowledgementFingerprints.size !== 1
    || !manifest.sourceInputs.toolchainAcknowledgementFingerprint
    || !acknowledgementFingerprints.has(
      manifest.sourceInputs.toolchainAcknowledgementFingerprint,
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceInputs", "toolchainAcknowledgementFingerprint"],
      message: "Every bundle item must retain the same source-bound toolchain acknowledgement.",
    });
  }
});

export type ProductionDraftBundleManifest = z.infer<
  typeof productionDraftBundleManifestSchema
>;

export const productionReadinessReasonSchema = z.enum([
  "MISSING_INVENTORY",
  "SOURCE_INVENTORY_MISMATCH",
  "MISSING_RECREATION",
  "INVALID_RECREATION",
  "MISSING_CATALOGUE_APPROVAL",
  "STALE_CATALOGUE_EVIDENCE",
  "MISSING_AUDIO_REVIEW",
  "STALE_AUDIO_REVIEW",
  "AUDIO_REJECTED",
  "MISSING_RIGHTS_RECORD",
  "STALE_RIGHTS_RECORD",
  "RIGHTS_NOT_PUBLIC",
  "LIVE_YOUTUBE_REFRESH_REQUIRED",
  "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
  "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
  "MISSING_TOOLCHAIN_ACKNOWLEDGEMENT",
]);

export const productionReadinessReportSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: isoTimestampSchema,
  summary: z.object({
    inventory: z.number().int().nonnegative(),
    validRecreations: z.number().int().nonnegative(),
    catalogueApproved: z.number().int().nonnegative(),
    audioApproved: z.number().int().nonnegative(),
    draftBundleEligible: z.number().int().nonnegative(),
    publicPublicationReady: z.literal(0),
  }).strict(),
  candidates: z.array(z.object({
    youtubeVideoId: videoIdSchema,
    artifactFingerprint: sha256Schema.nullable(),
    draftBundleEligible: z.boolean(),
    publicPublicationReady: z.literal(false),
    blockers: z.array(productionReadinessReasonSchema),
    detail: z.string().max(2_000).nullable(),
  }).strict()),
}).strict();

export type ProductionReadinessReport = z.infer<typeof productionReadinessReportSchema>;

type VerifiedRecreation = {
  directory: string;
  manifest: z.infer<typeof symbolicRecreationManifestSchema>;
  artifactFingerprint: string;
  sourceSha256: string;
  files: {
    orchestration: { sourcePath: string; bytes: number; sha256: string };
    runnerReceipt: { sourcePath: string; bytes: number; sha256: string };
    midi: { sourcePath: string; bytes: number; sha256: string };
    renderReceipt: { sourcePath: string; bytes: number; sha256: string };
  };
  manualClassification: z.infer<typeof manualClassificationProvenanceSchema> | null;
  stems: Array<{
    sourcePath: string;
    slot: number;
    role: "drums" | "bass" | "accompaniment" | "lead";
    label: string;
    bytes: number;
    sha256: string;
    sampleRate: 44_100;
    channels: 2;
    bitsPerSample: 24;
    frameCount: 1_058_400;
    durationMs: 24_000;
    waveformPeaks: number[];
  }>;
  models: Array<z.infer<typeof modelProvenanceSchema>>;
  renderer: z.infer<typeof bundleItemSchema>["provenance"]["renderer"];
};

const OUTPUT_ROLE_BY_SOURCE = {
  drums: "drums",
  bass: "bass",
  other: "accompaniment",
  vocals: "lead",
} as const;

async function assertRegularRecreationFiles(
  root: string,
  filePaths: readonly string[],
): Promise<void> {
  const resolvedRoot = path.resolve(root);
  const rootStat = await lstat(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Recreation root must be a real directory, not a symbolic link.");
  }
  const canonicalRoot = await realpath(resolvedRoot);
  for (const filePath of filePaths) {
    const resolvedFile = path.resolve(filePath);
    const relative = path.relative(resolvedRoot, resolvedFile);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`Recreation artifact escapes its root: ${filePath}`);
    }
    let current = resolvedRoot;
    for (const segment of relative.split(path.sep).slice(0, -1)) {
      current = path.join(current, segment);
      const currentStat = await lstat(current);
      if (!currentStat.isDirectory() || currentStat.isSymbolicLink()) {
        throw new Error(`Recreation artifact uses a symbolic or non-directory parent: ${filePath}`);
      }
    }
    const fileStat = await lstat(resolvedFile);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error(`Recreation artifact must be a regular file: ${filePath}`);
    }
    const canonicalFile = await realpath(resolvedFile);
    const canonicalRelative = path.relative(canonicalRoot, canonicalFile);
    if (
      !canonicalRelative
      || canonicalRelative === ".."
      || canonicalRelative.startsWith(`..${path.sep}`)
      || path.isAbsolute(canonicalRelative)
    ) {
      throw new Error(`Recreation artifact resolves outside its root: ${filePath}`);
    }
  }
}

export async function verifyReviewedHybridRecreation(directory: string): Promise<VerifiedRecreation> {
  const orchestrationPath = path.join(directory, "orchestration.json");
  const runnerPath = path.join(directory, "receipt.json");
  const midiPath = path.join(directory, "transcription.mid");
  const renderReceiptPath = path.join(directory, "rendered", "render-receipt.json");
  await assertRegularRecreationFiles(directory, [
    orchestrationPath,
    runnerPath,
    midiPath,
    renderReceiptPath,
  ]);
  const orchestrationPayload = await readJson(orchestrationPath);
  const manifest = symbolicRecreationManifestSchema.parse(orchestrationPayload.value);
  if (manifest.profile !== "hybrid" || manifest.execution === "SMALL") {
    throw new Error("Production candidates must come from the hybrid profile (an explicit Small fallback is allowed).");
  }
  const expectedInputFingerprint = symbolicRecreationInputFingerprint({
    videoId: manifest.youtubeVideoId,
    sourceSha256: manifest.source.sha256,
    checkpointFingerprint: manifest.separationCheckpoint.inputFingerprint,
    stems: manifest.separationCheckpoint.stems,
    settings: manifest.settings,
  });
  if (manifest.inputFingerprint !== expectedInputFingerprint) {
    throw new Error("The recreation input fingerprint does not match its source, checkpoint, stems, and settings.");
  }
  const runnerPayload = await readJson(runnerPath);
  const midi = await readFile(midiPath);
  const midiSha256 = createHash("sha256").update(midi).digest("hex");
  let expectedRoles: Array<"drums" | "bass" | "accompaniment" | "lead">;
  let models: Array<z.infer<typeof modelProvenanceSchema>>;
  if (manifest.execution === "HYBRID") {
    const runner = hybridRunnerReceiptSchema.parse(runnerPayload.value);
    if (
      manifest.settings.profile !== "hybrid"
      || manifest.runner.schemaVersion !== runner.schema_version
      || runner.family_policy !== manifest.settings.familyPolicy
      || runner.models.baseline.dtype !== manifest.settings.baseline.dtype
      || runner.models.baseline.beam_size !== manifest.settings.baseline.beamSize
      || runner.models.refinement.dtype !== manifest.settings.refinement.dtype
      || runner.models.refinement.beam_size !== manifest.settings.refinement.beamSize
      || runner.models.baseline.cfg_coef !== manifest.settings.cfgCoef
      || runner.models.refinement.cfg_coef !== manifest.settings.cfgCoef
      || runner.models.baseline.device.requested !== manifest.settings.device
      || runner.models.refinement.device.requested !== manifest.settings.device
    ) {
      throw new Error("The hybrid runner receipt does not match the recreation settings.");
    }
    if (runner.output.bytes !== midi.byteLength || runner.output.sha256 !== midiSha256) {
      throw new Error("The MIDI no longer matches its runner receipt.");
    }
    expectedRoles = runner.selection.map((entry) => OUTPUT_ROLE_BY_SOURCE[entry.source_role]);
    models = [runner.models.baseline, runner.models.refinement].map((model) =>
      modelProvenanceSchema.parse({
        repository: model.repository,
        repositoryUrl: `https://huggingface.co/${model.repository}`,
        variant: model.variant,
        license: model.license,
        weightsSha256: model.weights_sha256,
        publicationClearanceRecorded: false,
      }));
    if (runner.models.percussion_rescue) {
      const rescue = runner.models.percussion_rescue;
      const weights = rescue.model.files.find((file) =>
        file.path === "variables/variables.data-00000-of-00001");
      models.push(modelProvenanceSchema.parse({
        repository: rescue.provider.repository,
        repositoryUrl: rescue.provider.repository_url,
        variant: rescue.model.name,
        license: rescue.provider.license,
        licenseScope: "CODE_ONLY",
        checkpointLicenseIdentifier: null,
        checkpointLicenseReviewRequired: true,
        weightsSha256: weights?.sha256,
        codeCommit: rescue.provider.commit,
        releaseTag: rescue.model.release_tag,
        adapterSha256: rescue.adapter_sha256,
        mappingProfile: rescue.mapping.profile,
        publicationClearanceRecorded: false,
      }));
    }
    if (runner.models.vocal_rescue) {
      const rescue = runner.models.vocal_rescue;
      models.push(modelProvenanceSchema.parse({
        repository: rescue.provider.repository,
        repositoryUrl: rescue.provider.repository_url,
        variant: `${rescue.model.name}_${rescue.model.serialization}`,
        license: rescue.provider.license,
        licenseScope: "CODE_AND_BUNDLED_MODEL",
        weightsSha256: rescue.model.file.sha256,
        codeCommit: rescue.provider.commit,
        releaseTag: rescue.provider.release_tag,
        distributionSha256: rescue.distribution.sha256,
        adapterSha256: rescue.adapter_sha256,
        settingsSha256: rescue.settings_sha256,
        mappingProfile: rescue.mapping.profile,
        runtime: rescue.settings.runtime,
        attributionRequired: true,
        publicationClearanceRecorded: false,
      }));
    }
  } else {
    const runner = multipassRunnerReceiptSchema.parse(runnerPayload.value);
    if (
      runner.model.variant !== "small"
      || runner.model.repository !== "MuScriptor/muscriptor-small"
      || runner.decoding.dtype !== manifest.settings.baseline.dtype
      || runner.decoding.beam_size !== manifest.settings.baseline.beamSize
      || runner.decoding.cfg_coef !== manifest.settings.cfgCoef
      || runner.device.requested !== manifest.settings.device
    ) {
      throw new Error("The Small fallback runner receipt does not match the recreation settings.");
    }
    if (runner.output.bytes !== midi.byteLength || runner.output.sha256 !== midiSha256) {
      throw new Error("The MIDI no longer matches its runner receipt.");
    }
    expectedRoles = runner.inputs.map((entry) => entry.output_role);
    models = [modelProvenanceSchema.parse({
      repository: runner.model.repository,
      repositoryUrl: `https://huggingface.co/${runner.model.repository}`,
      variant: runner.model.variant,
      license: runner.model.license,
      weightsSha256: runner.model.weights_sha256,
      publicationClearanceRecorded: false,
    })];
  }
  const runnerInputs = manifest.execution === "HYBRID"
    ? hybridRunnerReceiptSchema.parse(runnerPayload.value).inputs
    : multipassRunnerReceiptSchema.parse(runnerPayload.value).inputs;
  if (
    runnerInputs.length !== manifest.separationCheckpoint.stems.length
    || runnerInputs.some((input, index) => {
      const checkpointStem = manifest.separationCheckpoint.stems[index];
      return !checkpointStem
        || input.source_role !== checkpointStem.role
        || input.bytes !== checkpointStem.bytes
        || input.sha256 !== checkpointStem.sha256;
    })
  ) {
    throw new Error("The runner inputs are not bound to the recreation checkpoint stems.");
  }
  const renderReceiptPayload = await readJson(renderReceiptPath);
  const render = renderReceiptSchema.parse(renderReceiptPayload.value);
  const hasClassificationArtifacts = manifest.artifacts.classificationReceipt !== undefined
    && manifest.artifacts.classificationResolution !== undefined;
  if (hasClassificationArtifacts !== (render.manual_resolution !== undefined)) {
    throw new Error(
      "Manual classification provenance must appear in both the orchestration and render receipt.",
    );
  }
  let manualClassification: VerifiedRecreation["manualClassification"] = null;
  if (hasClassificationArtifacts) {
    const classificationReceiptPath = path.join(
      directory,
      manifest.artifacts.classificationReceipt!,
    );
    const classificationResolutionPath = path.join(
      directory,
      manifest.artifacts.classificationResolution!,
    );
    await assertRegularRecreationFiles(directory, [
      classificationReceiptPath,
      classificationResolutionPath,
    ]);
    const [classificationPayload, resolutionPayload] = await Promise.all([
      readJson(classificationReceiptPath),
      readJson(classificationResolutionPath),
    ]);
    const classificationReceipt = midiClassificationReceiptSchema.parse(
      classificationPayload.value,
    );
    const resolution = midiClassificationResolutionSchema.parse(resolutionPayload.value);
    const resolutionSha256 = createHash("sha256").update(resolutionPayload.bytes).digest("hex");
    const runnerProvenanceSha256 = symbolicRunnerProvenanceFingerprint(
      runnerPayload.value as object,
    );
    if (
      classificationReceipt.input.bytes !== midi.byteLength
      || classificationReceipt.input.sha256 !== midiSha256
      || classificationReceipt.runner_provenance_sha256 !== runnerProvenanceSha256
      || resolution.subject_sha256 !== classificationReceipt.subject_sha256
      || resolution.input_sha256 !== midiSha256
      || resolution.runner_provenance_sha256 !== runnerProvenanceSha256
      || resolution.classifier_sha256 !== classificationReceipt.classifier.source_sha256
    ) {
      throw new Error("Manual classification evidence is stale or not bound to this recreation.");
    }
    const unresolved = classificationReceipt.classification.tracks.filter(
      (track) => track.assigned_role === null,
    );
    const assignments = new Map(
      resolution.assignments.map((assignment) => [assignment.track_index, assignment.assigned_role]),
    );
    const resolvedRoleSet = new Set(
      classificationReceipt.classification.tracks.map((track) =>
        track.assigned_role ?? assignments.get(track.index)),
    );
    const resolvedRoles = (["drums", "bass", "accompaniment", "lead"] as const)
      .filter((role) => resolvedRoleSet.has(role));
    if (
      assignments.size !== unresolved.length
      || JSON.stringify(resolvedRoles) !== JSON.stringify(expectedRoles)
      || unresolved.some((track) => !assignments.has(track.index))
    ) {
      throw new Error("Manual classification must assign every and only unresolved track.");
    }
    for (const track of unresolved) {
      const role = assignments.get(track.index)!;
      if (
        !track.candidates.includes(role)
        || (role === "drums" && !track.channels.includes(9))
        || (role !== "drums" && track.channels.includes(9))
        || (track.channels.includes(9) && track.channels.some((channel) => channel !== 9))
      ) {
        throw new Error(`Manual classification for track ${track.index} is not an allowed safe role.`);
      }
    }
    const renderedTracks = new Map(render.classification.tracks.map((track) => [track.index, track]));
    if (renderedTracks.size !== classificationReceipt.classification.tracks.length) {
      throw new Error("Rendered classification tracks do not match the reviewed classification.");
    }
    for (const reviewedTrack of classificationReceipt.classification.tracks) {
      const renderedTrack = renderedTracks.get(reviewedTrack.index);
      const selectedRole = reviewedTrack.assigned_role ?? assignments.get(reviewedTrack.index);
      const expectedEvidence = reviewedTrack.assigned_role === null && selectedRole
        ? [...reviewedTrack.evidence, `manual review selected ${selectedRole} from recorded candidates`]
        : reviewedTrack.evidence;
      if (
        !renderedTrack
        || renderedTrack.name !== reviewedTrack.name
        || renderedTrack.note_count !== reviewedTrack.note_count
        || JSON.stringify(renderedTrack.channels) !== JSON.stringify(reviewedTrack.channels)
        || JSON.stringify(renderedTrack.programs) !== JSON.stringify(reviewedTrack.programs)
        || renderedTrack.assigned_role !== selectedRole
        || JSON.stringify(renderedTrack.candidates) !== JSON.stringify([selectedRole])
        || JSON.stringify(renderedTrack.evidence) !== JSON.stringify(expectedEvidence)
      ) {
        throw new Error(`Rendered classification track ${reviewedTrack.index} changed after review.`);
      }
    }
    const embeddedResolution = render.manual_resolution!;
    if (
      embeddedResolution.resolution_sha256 !== resolutionSha256
      || JSON.stringify({
        schema_version: embeddedResolution.schema_version,
        status: embeddedResolution.status,
        reviewed_at: embeddedResolution.reviewed_at,
        reviewed_by: embeddedResolution.reviewed_by,
        subject_sha256: embeddedResolution.subject_sha256,
        input_sha256: embeddedResolution.input_sha256,
        runner_provenance_sha256: embeddedResolution.runner_provenance_sha256,
        classifier_sha256: embeddedResolution.classifier_sha256,
        assignments: embeddedResolution.assignments,
      }) !== JSON.stringify(resolution)
    ) {
      throw new Error("Render receipt does not preserve the exact manual classification resolution.");
    }
    manualClassification = manualClassificationProvenanceSchema.parse({
      classificationReceipt: {
        bytes: classificationPayload.bytes.byteLength,
        sha256: createHash("sha256").update(classificationPayload.bytes).digest("hex"),
      },
      resolution: {
        bytes: resolutionPayload.bytes.byteLength,
        sha256: resolutionSha256,
      },
      subjectSha256: classificationReceipt.subject_sha256,
      midiSha256,
      runnerProvenanceSha256,
      classifier: {
        name: classificationReceipt.classifier.name,
        version: classificationReceipt.classifier.version,
        sourceSha256: classificationReceipt.classifier.source_sha256,
      },
      reviewedAt: resolution.reviewed_at,
      reviewedBy: resolution.reviewed_by,
      assignments: resolution.assignments.map((assignment) => ({
        trackIndex: assignment.track_index,
        assignedRole: assignment.assigned_role,
      })),
    });
  }
  if (
    render.soundfont.name !== PRODUCTION_RENDERER_PROVENANCE.soundfont.name
    || render.soundfont.sha256 !== PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256
    || render.fluidsynth.version !== PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version
    || render.fluidsynth.sha256
      !== PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256
  ) {
    throw new Error(
      "Production candidates must use the exact checksum-pinned FluidSynth and SoundFont renderer assets.",
    );
  }
  await assertRegularRecreationFiles(
    directory,
    render.outputs.map((output) => path.join(directory, "rendered", output.path)),
  );
  await verifySymbolicRenderOutput(path.join(directory, "rendered"), midiSha256);
  const runnerOutput = manifest.execution === "HYBRID"
    ? hybridRunnerReceiptSchema.parse(runnerPayload.value).output
    : multipassRunnerReceiptSchema.parse(runnerPayload.value).output;
  if (
    render.input.bytes !== runnerOutput.bytes
    || render.input.sha256 !== runnerOutput.sha256
    || render.input.midi_format !== runnerOutput.midi_format
    || render.input.track_count !== runnerOutput.track_count
    || path.basename(render.input.path) !== runnerOutput.path
  ) {
    throw new Error("The render receipt input is not bound to the runner MIDI.");
  }
  if (JSON.stringify(render.outputs.map((output) => output.role)) !== JSON.stringify(expectedRoles)) {
    throw new Error("Rendered role order does not match the selected transcription passes.");
  }
  const stems = [] as VerifiedRecreation["stems"];
  for (const output of render.outputs) {
    const sourcePath = path.join(directory, "rendered", output.path);
    const bytes = await readFile(sourcePath);
    const inspected = inspectPcmWav(bytes);
    if (
      inspected.bytes !== output.bytes
      || inspected.checksumSha256 !== output.sha256
      || inspected.sampleRate !== 44_100
      || inspected.channels !== 2
      || inspected.bitsPerSample !== 24
      || inspected.frameCount !== 44_100 * 24
      || inspected.durationMs !== 24_000
    ) {
      throw new Error(`Rendered WAV is not production-shaped: ${output.path}`);
    }
    stems.push({
      sourcePath,
      slot: output.ordinal,
      role: output.role,
      label: output.label,
      bytes: output.bytes,
      sha256: output.sha256,
      sampleRate: 44_100,
      channels: 2,
      bitsPerSample: 24,
      frameCount: 1_058_400,
      durationMs: 24_000,
      waveformPeaks: inspected.waveformPeaks,
    });
  }
  const fileFacts = {
    orchestration: {
      sourcePath: orchestrationPath,
      bytes: orchestrationPayload.bytes.byteLength,
      sha256: createHash("sha256").update(orchestrationPayload.bytes).digest("hex"),
    },
    runnerReceipt: {
      sourcePath: runnerPath,
      bytes: runnerPayload.bytes.byteLength,
      sha256: createHash("sha256").update(runnerPayload.bytes).digest("hex"),
    },
    midi: { sourcePath: midiPath, bytes: midi.byteLength, sha256: midiSha256 },
    renderReceipt: {
      sourcePath: renderReceiptPath,
      bytes: renderReceiptPayload.bytes.byteLength,
      sha256: createHash("sha256").update(renderReceiptPayload.bytes).digest("hex"),
    },
  };
  const artifactFingerprint = reviewedRecreationArtifactFingerprint({
    youtubeVideoId: manifest.youtubeVideoId,
    recreationInputFingerprint: manifest.inputFingerprint,
    execution: manifest.execution,
    sourceSha256: manifest.source.sha256,
    orchestrationSha256: fileFacts.orchestration.sha256,
    runnerReceiptSha256: fileFacts.runnerReceipt.sha256,
    midiSha256,
    renderReceiptSha256: fileFacts.renderReceipt.sha256,
    ...(manualClassification ? {
      manualClassification: {
        classificationReceiptSha256: manualClassification.classificationReceipt.sha256,
        resolutionSha256: manualClassification.resolution.sha256,
      },
    } : {}),
    stems: stems.map((stem) => ({
      slot: stem.slot,
      role: stem.role,
      bytes: stem.bytes,
      sha256: stem.sha256,
    })),
  });
  return {
    directory,
    manifest,
    artifactFingerprint,
    sourceSha256: manifest.source.sha256,
    files: fileFacts,
    manualClassification,
    stems,
    models,
    renderer: {
      name: render.renderer.name,
      version: render.renderer.version,
      soundfont: render.soundfont.name,
      soundfontSha256: render.soundfont.sha256,
      soundfontSourceUrl: PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl,
      soundfontLicenseIdentifier:
        PRODUCTION_RENDERER_PROVENANCE.soundfont.licenseIdentifier,
      soundfontLicenseReviewRequired:
        PRODUCTION_RENDERER_PROVENANCE.soundfont.licenseReviewRequired,
      fluidsynthVersion: render.fluidsynth.version,
      fluidsynthSha256: render.fluidsynth.sha256,
      fluidsynthDistributionUrl:
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
      fluidsynthArchiveSha256:
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
    },
  };
}

export type ProductionBundleOptions = {
  projectRoot?: string;
  inventoryPath?: string;
  reviewedPath?: string;
  youtubeEvidencePath?: string;
  identitySuggestionsPath?: string;
  releaseEvidencePath?: string;
  audioReviewsPath?: string;
  rightsPath?: string;
  toolchainAcknowledgementPath?: string;
  recreationRoot?: string;
  outputRoot?: string;
  now?: Date;
};

const defaults = {
  inventoryPath: "var/private-library/inventory.v1.json",
  reviewedPath: "var/private-library/reviewed.v1.json",
  youtubeEvidencePath: "var/private-library/youtube.v1.json",
  identitySuggestionsPath: "var/private-library/identity-suggestions.v1.json",
  releaseEvidencePath: "var/private-library/release-evidence.v1.json",
  audioReviewsPath: "var/private-library/audio-reviews.v1.json",
  rightsPath: "var/private-library/production-rights.v1.json",
  toolchainAcknowledgementPath:
    "var/private-library/production-toolchain-acknowledgement.v1.json",
  recreationRoot: "var/private-library/recreations/hybrid",
  outputRoot: "var/private-library/production-bundles",
} as const;

function resolveOptions(options: ProductionBundleOptions) {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const resolve = (value: string) => path.resolve(projectRoot, value);
  return {
    projectRoot,
    inventoryPath: resolve(options.inventoryPath ?? defaults.inventoryPath),
    reviewedPath: resolve(options.reviewedPath ?? defaults.reviewedPath),
    youtubeEvidencePath: resolve(options.youtubeEvidencePath ?? defaults.youtubeEvidencePath),
    identitySuggestionsPath: resolve(
      options.identitySuggestionsPath ?? defaults.identitySuggestionsPath,
    ),
    releaseEvidencePath: resolve(options.releaseEvidencePath ?? defaults.releaseEvidencePath),
    audioReviewsPath: resolve(options.audioReviewsPath ?? defaults.audioReviewsPath),
    rightsPath: resolve(options.rightsPath ?? defaults.rightsPath),
    toolchainAcknowledgementPath: resolve(
      options.toolchainAcknowledgementPath ?? defaults.toolchainAcknowledgementPath,
    ),
    recreationRoot: resolve(options.recreationRoot ?? defaults.recreationRoot),
    outputRoot: resolve(options.outputRoot ?? defaults.outputRoot),
    now: options.now ?? new Date(),
  };
}

function reviewedApproved(record: ReviewedYouTubeCorpusRecord | undefined) {
  return record?.decision === "APPROVED" ? record : null;
}

function rightsForPublicCheck(rights: ProductionRights) {
  return {
    ...rights,
    validFrom: rights.validFrom ? new Date(rights.validFrom) : null,
    validUntil: rights.validUntil ? new Date(rights.validUntil) : null,
  };
}

function knownPublicationBlockers(rights: ProductionRights, now: Date) {
  const blockers: z.infer<typeof bundleItemSchema>["knownPublicationBlockers"] = [
    "LIVE_YOUTUBE_REFRESH_REQUIRED",
    "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
    "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
  ];
  if (!rightsPermitPublicAccess(rightsForPublicCheck(rights), now)) {
    blockers.push("RIGHTS_EVIDENCE_REQUIRED");
  }
  return blockers;
}

function importKey(videoId: string): string {
  const digest = createHash("sha256")
    .update("musicue-production-draft-import-v1\0", "utf8")
    .update(videoId, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `youtube-${digest}`;
}

function assetId(videoId: string, slot: number, sha256: string): string {
  const digest = createHash("sha256")
    .update("musicue-production-draft-asset-v1\0", "utf8")
    .update(`${videoId}\0${slot}\0${sha256}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `asset-${digest}`;
}

type PlannedCandidate = {
  item: z.infer<typeof bundleItemSchema> | null;
  report: ProductionReadinessReport["candidates"][number];
  recreation: VerifiedRecreation | null;
};

export async function planProductionDraftBundle(options: ProductionBundleOptions = {}): Promise<{
  report: ProductionReadinessReport;
  items: Array<{ item: z.infer<typeof bundleItemSchema>; recreation: VerifiedRecreation }>;
  sourceInputs: BundleCore["sourceInputs"];
}> {
  const resolved = resolveOptions(options);
  const [
    inventoryPayload,
    reviewedPayload,
    audioPayload,
    rightsPayload,
    toolchainAcknowledgementPayload,
    youtubeEvidencePayload,
    identitySuggestionsPayload,
    releaseEvidencePayload,
  ] = await Promise.all([
    readJson(resolved.inventoryPath),
    optionalJson(resolved.reviewedPath),
    optionalJson(resolved.audioReviewsPath),
    optionalJson(resolved.rightsPath),
    optionalJson(resolved.toolchainAcknowledgementPath),
    optionalJson(resolved.youtubeEvidencePath),
    optionalJson(resolved.identitySuggestionsPath),
    optionalJson(resolved.releaseEvidencePath),
  ]);
  const inventory = privateLibraryInventorySchema.parse(inventoryPayload.value);
  const reviewed = reviewedPayload
    ? reviewedYouTubeCorpusFileSchema.parse(reviewedPayload.value)
    : reviewedYouTubeCorpusFileSchema.parse({ schemaVersion: 1, records: [] });
  const audioReviews = audioPayload
    ? productionAudioReviewFileSchema.parse(audioPayload.value)
    : productionAudioReviewFileSchema.parse({ schemaVersion: 1, records: [] });
  const rightsFile = rightsPayload
    ? productionRightsFileSchema.parse(rightsPayload.value)
    : productionRightsFileSchema.parse({ schemaVersion: 1, records: [] });
  let toolchainAcknowledgement: ProductionToolchainAcknowledgement | null = null;
  let toolchainAcknowledgementFailure: string | null = null;
  if (toolchainAcknowledgementPayload) {
    const parsed = productionToolchainAcknowledgementSchema.safeParse(
      toolchainAcknowledgementPayload.value,
    );
    if (!parsed.success) {
      toolchainAcknowledgementFailure = parsed.error.issues[0]?.message
        ?? "Toolchain acknowledgement is invalid.";
    } else if (new Date(parsed.data.reviewedAt).getTime() > resolved.now.getTime()) {
      toolchainAcknowledgementFailure = "Toolchain acknowledgement cannot be future-dated.";
    } else {
      toolchainAcknowledgement = parsed.data;
    }
  } else {
    toolchainAcknowledgementFailure =
      "A noncommercial draft-staging toolchain acknowledgement is required.";
  }
  const toolchainAcknowledgementFingerprint = toolchainAcknowledgement
    ? productionToolchainAcknowledgementFingerprint(toolchainAcknowledgement)
    : null;
  const inventorySha256 = createHash("sha256").update(inventoryPayload.bytes).digest("hex");
  const inventoryById = new Map(inventory.entries.map((entry) => [entry.youtubeVideoId, entry]));
  const approvedReviews = reviewed.records.filter((record) => record.decision === "APPROVED");
  const hasAutomaticReviews = approvedReviews.some(isAutomaticExactPrivateLibraryReview);
  const hasManualReviews = approvedReviews.some(
    (record) => !isAutomaticExactPrivateLibraryReview(record),
  );
  let automaticCatalogueEvidence: BundleCore["sourceInputs"]["automaticCatalogueEvidence"] = null;
  let manualCatalogueEvidence: BundleCore["sourceInputs"]["manualCatalogueEvidence"] = null;
  let catalogueEvidenceFailure: string | null = null;
  let currentSuggestions: z.infer<typeof privateLibraryIdentitySuggestionsSchema> | null = null;
  let currentReleaseEvidence: z.infer<typeof privateLibraryMusicBrainzEvidenceSchema> | null = null;
  const currentAutomaticReviews = new Map<string, ReviewedYouTubeCorpusRecord>();
  if (hasAutomaticReviews || hasManualReviews) {
    if (!youtubeEvidencePayload || !identitySuggestionsPayload || !releaseEvidencePayload) {
      catalogueEvidenceFailure =
        "Current YouTube, Apple suggestion, and MusicBrainz release evidence are all required to revalidate catalogue approvals.";
    } else {
      try {
        const youtubeSha256 = createHash("sha256").update(youtubeEvidencePayload.bytes).digest("hex");
        const identitySuggestionsSha256 = createHash("sha256")
          .update(identitySuggestionsPayload.bytes)
          .digest("hex");
        const releaseEvidenceSha256 = createHash("sha256")
          .update(releaseEvidencePayload.bytes)
          .digest("hex");
        const youtubeEvidence = privateLibraryYouTubeEvidenceSchema.parse(
          youtubeEvidencePayload.value,
        );
        if (youtubeEvidence.inventorySha256 !== inventorySha256) {
          throw new Error("Current YouTube evidence is not bound to the current source inventory.");
        }
        for (const evidenceEntry of youtubeEvidence.entries) {
          const inventoryEntry = inventoryById.get(evidenceEntry.youtubeVideoId);
          if (
            !inventoryEntry
            || JSON.stringify(evidenceEntry.source) !== JSON.stringify(inventoryEntry.source)
          ) {
            throw new Error(
              `Current YouTube evidence source does not match inventory for ${evidenceEntry.youtubeVideoId}.`,
            );
          }
        }
        const suggestions = privateLibraryIdentitySuggestionsSchema.parse(
          identitySuggestionsPayload.value,
        );
        const releaseEvidence = privateLibraryMusicBrainzEvidenceSchema.parse(
          releaseEvidencePayload.value,
        );
        if (
          suggestions.inventorySha256 !== inventorySha256
          || suggestions.youtubeEvidenceSha256 !== youtubeSha256
          || releaseEvidence.inventorySha256 !== inventorySha256
          || releaseEvidence.youtubeEvidenceSha256 !== youtubeSha256
          || releaseEvidence.identitySuggestionsSha256 !== identitySuggestionsSha256
        ) {
          throw new Error(
            "Current Apple and MusicBrainz evidence is not bound to the current inventory and YouTube evidence.",
          );
        }
        for (const suggestion of suggestions.entries) {
          if (suggestion.sourceSha256 !== inventoryById.get(suggestion.youtubeVideoId)?.source.sha256) {
            throw new Error(
              `Current Apple suggestion source does not match inventory for ${suggestion.youtubeVideoId}.`,
            );
          }
        }
        currentSuggestions = suggestions;
        currentReleaseEvidence = releaseEvidence;
        const evidenceHashes = {
          youtubeSha256,
          identitySuggestionsSha256,
          releaseEvidenceSha256,
        };
        if (hasAutomaticReviews) {
          const rebuilt = buildExactPrivateLibraryReviews({
            suggestions,
            identitySuggestionsSha256,
            youtubeEvidence,
            youtubeEvidenceSha256: youtubeSha256,
            musicBrainzEvidence: releaseEvidence,
            existing: reviewedYouTubeCorpusFileSchema.parse({ schemaVersion: 1, records: [] }),
            now: resolved.now,
          });
          for (const record of rebuilt.reviewed.records) {
            currentAutomaticReviews.set(record.identity.videoId, record);
          }
          automaticCatalogueEvidence = evidenceHashes;
        }
        if (hasManualReviews) manualCatalogueEvidence = evidenceHashes;
      } catch (error) {
        currentSuggestions = null;
        currentReleaseEvidence = null;
        currentAutomaticReviews.clear();
        automaticCatalogueEvidence = null;
        manualCatalogueEvidence = null;
        catalogueEvidenceFailure = error instanceof Error ? error.message : String(error);
      }
    }
  }
  const suggestionsById = new Map(
    currentSuggestions?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
  );
  const releaseEvidenceById = new Map(
    currentReleaseEvidence?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
  );
  const catalogueReviewIsCurrent = (
    record: ReviewedYouTubeCorpusRecord | null | undefined,
    inventoryEntry = record ? inventoryById.get(record.identity.videoId) : undefined,
  ): boolean => {
    return catalogueReviewEvidenceStatus({
      review: record,
      inventoryEntry,
      suggestionEntry: record ? suggestionsById.get(record.identity.videoId) : undefined,
      releaseEvidenceEntry: record ? releaseEvidenceById.get(record.identity.videoId) : undefined,
      rebuiltAutomaticReview: record
        ? currentAutomaticReviews.get(record.identity.videoId)
        : undefined,
    }).current;
  };
  const reviewedById = new Map(reviewed.records.map((record) => [record.identity.videoId, record]));
  const audioByVideo = new Map<string, ProductionAudioReviewFile["records"]>();
  for (const review of audioReviews.records) {
    audioByVideo.set(review.youtubeVideoId, [...(audioByVideo.get(review.youtubeVideoId) ?? []), review]);
  }
  const rightsByVideo = new Map<string, typeof rightsFile.records>();
  for (const record of rightsFile.records) {
    rightsByVideo.set(record.youtubeVideoId, [...(rightsByVideo.get(record.youtubeVideoId) ?? []), record]);
  }
  let recreationNames: string[] = [];
  try {
    recreationNames = (await readdir(resolved.recreationRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && videoIdSchema.safeParse(entry.name).success)
      .map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const videoIds = [...new Set([
    ...inventory.entries.map((entry) => entry.youtubeVideoId),
    ...reviewed.records.map((record) => record.identity.videoId),
    ...audioReviews.records.map((record) => record.youtubeVideoId),
    ...rightsFile.records.map((record) => record.youtubeVideoId),
    ...recreationNames,
  ])].sort((left, right) => left.localeCompare(right));
  const planned: PlannedCandidate[] = [];
  for (const youtubeVideoId of videoIds) {
    const blockers = [] as Array<z.infer<typeof productionReadinessReasonSchema>>;
    let detail: string | null = null;
    let recreation: VerifiedRecreation | null = null;
    if (!toolchainAcknowledgement) {
      blockers.push("MISSING_TOOLCHAIN_ACKNOWLEDGEMENT");
      detail = toolchainAcknowledgementFailure;
    }
    const inventoryEntry = inventoryById.get(youtubeVideoId);
    if (!inventoryEntry) blockers.push("MISSING_INVENTORY");
    if (!recreationNames.includes(youtubeVideoId)) {
      blockers.push("MISSING_RECREATION");
    } else {
      try {
        recreation = await verifyReviewedHybridRecreation(path.join(resolved.recreationRoot, youtubeVideoId));
        if (recreation.manifest.youtubeVideoId !== youtubeVideoId) {
          throw new Error("Recreation directory and manifest video IDs differ.");
        }
        if (
          inventoryEntry
          && JSON.stringify(recreation.manifest.source) !== JSON.stringify(inventoryEntry.source)
        ) {
          blockers.push("SOURCE_INVENTORY_MISMATCH");
        }
      } catch (error) {
        blockers.push("INVALID_RECREATION");
        detail = error instanceof Error ? error.message.slice(0, 2_000) : String(error).slice(0, 2_000);
      }
    }
    const reviewedCatalog = reviewedApproved(reviewedById.get(youtubeVideoId));
    const catalog = catalogueReviewIsCurrent(reviewedCatalog) ? reviewedCatalog : null;
    if (!reviewedCatalog) {
      blockers.push("MISSING_CATALOGUE_APPROVAL");
    } else if (!catalog) {
      blockers.push("STALE_CATALOGUE_EVIDENCE");
      detail ??= (catalogueEvidenceFailure
        ?? "The catalogue approval no longer matches its current selected cross-provider evidence.")
        .slice(0, 2_000);
    }
    const reviews = audioByVideo.get(youtubeVideoId) ?? [];
    const exactAudioReview = recreation
      ? reviews.find((review) => review.artifactFingerprint === recreation?.artifactFingerprint)
      : undefined;
    if (recreation && !exactAudioReview) {
      blockers.push(reviews.length > 0 ? "STALE_AUDIO_REVIEW" : "MISSING_AUDIO_REVIEW");
    } else if (exactAudioReview?.decision === "REJECTED") {
      blockers.push("AUDIO_REJECTED");
    }
    let rights: ProductionRights = { status: "RIGHTS_UNKNOWN" };
    if (catalog) {
      const records = rightsByVideo.get(youtubeVideoId) ?? [];
      const exactRights = records.find((record) =>
        record.catalogueApprovalFingerprint === reviewedCatalogueApprovalFingerprint(catalog));
      if (exactRights) rights = exactRights.rights;
      else blockers.push(records.length > 0 ? "STALE_RIGHTS_RECORD" : "MISSING_RIGHTS_RECORD");
      if (!rightsPermitPublicAccess(rightsForPublicCheck(rights), resolved.now)) {
        blockers.push("RIGHTS_NOT_PUBLIC");
      }
    } else {
      blockers.push("MISSING_RIGHTS_RECORD", "RIGHTS_NOT_PUBLIC");
    }
    blockers.push(
      "LIVE_YOUTUBE_REFRESH_REQUIRED",
      "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
      "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
    );
    const draftBlockers = new Set([
      "MISSING_INVENTORY",
      "SOURCE_INVENTORY_MISMATCH",
      "MISSING_RECREATION",
      "INVALID_RECREATION",
      "MISSING_CATALOGUE_APPROVAL",
      "STALE_CATALOGUE_EVIDENCE",
      "MISSING_AUDIO_REVIEW",
      "STALE_AUDIO_REVIEW",
      "AUDIO_REJECTED",
      "MISSING_TOOLCHAIN_ACKNOWLEDGEMENT",
    ]);
    const draftBundleEligible = Boolean(
      recreation
      && catalog
      && exactAudioReview?.decision === "APPROVED"
      && toolchainAcknowledgement
      && !blockers.some((blocker) => draftBlockers.has(blocker)),
    );
    let item: z.infer<typeof bundleItemSchema> | null = null;
    if (
      draftBundleEligible
      && recreation
      && catalog
      && exactAudioReview?.decision === "APPROVED"
      && toolchainAcknowledgement
    ) {
      const base = `items/${youtubeVideoId}`;
      const toArtifact = (
        name: keyof VerifiedRecreation["files"],
        bundlePath: string,
      ) => ({
        bundlePath,
        bytes: recreation!.files[name].bytes,
        sha256: recreation!.files[name].sha256,
      });
      const toDigest = (name: keyof VerifiedRecreation["files"]) => ({
        bytes: recreation!.files[name].bytes,
        sha256: recreation!.files[name].sha256,
      });
      item = bundleItemSchema.parse({
        importKey: importKey(youtubeVideoId),
        youtubeVideoId,
        catalogueApprovalFingerprint: reviewedCatalogueApprovalFingerprint(catalog),
        catalogue: {
          slug: catalog.song.slug,
          title: catalog.song.title,
          artist: catalog.song.artist,
          album: catalog.song.album ?? null,
          releaseYear: catalog.song.releaseYear,
          releaseYearEvidenceUrl: catalog.song.releaseYearEvidenceUrl,
          titleAliases: catalog.song.titleAliases,
          artistAliases: catalog.song.artistAliases,
          genres: catalog.song.genres,
          difficulty: catalog.song.difficulty,
          evidenceBinding: catalog.evidenceBinding ?? null,
          youtube: {
            videoId: youtubeVideoId,
            reviewedVideoTitle: catalog.identity.videoTitle,
            reviewedChannelId: catalog.identity.channelId,
            viewCount: null,
            viewsVerified: false,
            refreshRequired: true,
          },
        },
        rights,
        arrangement: {
          status: "DRAFT",
          durationMs: 24_000,
          sampleRate: 44_100,
          synchronizationConfirmedAt: null,
          publishedAt: null,
          hints: genericPrivateLibraryHints(catalog.song),
          stems: recreation.stems.map((stem) => ({
            assetId: assetId(youtubeVideoId, stem.slot, stem.sha256),
            slot: stem.slot,
            role: stem.role,
            instrument: stem.label,
            label: stem.label,
            bundlePath: `${base}/media/${String(stem.slot).padStart(2, "0")}-${stem.role}-${stem.sha256.slice(0, 12)}.wav`,
            contentType: "audio/wav",
            bytes: stem.bytes,
            sha256: stem.sha256,
            sampleRate: stem.sampleRate,
            channels: stem.channels,
            bitsPerSample: stem.bitsPerSample,
            frameCount: stem.frameCount,
            durationMs: stem.durationMs,
            waveformPeaks: stem.waveformPeaks,
          })),
        },
        provenance: {
          artifactFingerprint: recreation.artifactFingerprint,
          recreationInputFingerprint: recreation.manifest.inputFingerprint,
          profile: "hybrid",
          execution: recreation.manifest.execution,
          completedAt: recreation.manifest.completedAt,
          audioReviewedAt: exactAudioReview.reviewedAt,
          audioReviewedBy: exactAudioReview.reviewedBy,
          sourceSha256: recreation.sourceSha256,
          orchestration: toDigest("orchestration"),
          runnerReceipt: toDigest("runnerReceipt"),
          midi: toArtifact("midi", `${base}/transcription.mid`),
          renderReceipt: toDigest("renderReceipt"),
          manualClassification: recreation.manualClassification,
          models: recreation.models,
          toolchainAcknowledgement,
          renderer: recreation.renderer,
        },
        knownPublicationBlockers: knownPublicationBlockers(rights, resolved.now),
      });
    }
    planned.push({
      item,
      recreation,
      report: {
        youtubeVideoId,
        artifactFingerprint: recreation?.artifactFingerprint ?? null,
        draftBundleEligible,
        publicPublicationReady: false,
        blockers: [...new Set(blockers)],
        detail,
      },
    });
  }
  const items = planned.flatMap((candidate) =>
    candidate.item && candidate.recreation
      ? [{ item: candidate.item, recreation: candidate.recreation }]
      : []);
  return {
    report: productionReadinessReportSchema.parse({
      schemaVersion: 1,
      generatedAt: resolved.now.toISOString(),
      summary: {
        inventory: inventory.entries.length,
        validRecreations: planned.filter((candidate) => candidate.recreation).length,
        catalogueApproved: inventory.entries.filter((entry) =>
          catalogueReviewIsCurrent(reviewedApproved(reviewedById.get(entry.youtubeVideoId)))).length,
        audioApproved: planned.filter((candidate) => {
          if (!candidate.recreation) return false;
          return (audioByVideo.get(candidate.report.youtubeVideoId) ?? []).some((review) =>
            review.artifactFingerprint === candidate.recreation?.artifactFingerprint
            && review.decision === "APPROVED");
        }).length,
        draftBundleEligible: items.length,
        publicPublicationReady: 0,
      },
      candidates: planned.map((candidate) => candidate.report),
    }),
    items,
    sourceInputs: {
      inventorySha256,
      reviewedCatalogueSha256: reviewedPayload
        ? createHash("sha256").update(reviewedPayload.bytes).digest("hex")
        : hashJson("musicue-empty-reviewed-catalogue-v1", { schemaVersion: 1, records: [] }),
      audioReviewsSha256: audioPayload
        ? createHash("sha256").update(audioPayload.bytes).digest("hex")
        : hashJson("musicue-empty-production-audio-reviews-v1", { schemaVersion: 1, records: [] }),
      rightsSha256: rightsPayload
        ? createHash("sha256").update(rightsPayload.bytes).digest("hex")
        : null,
      automaticCatalogueEvidence,
      manualCatalogueEvidence,
      toolchainAcknowledgementFingerprint,
    },
  };
}

const POLICY = productionPolicySchema.parse({
  intent: "DRAFT_IMPORT_ONLY",
  arrangementStatus: "DRAFT",
  revisionPublishedAt: null,
  mediaQuarantined: true,
  createDailyPuzzle: false,
  createPackItems: false,
  requireLiveYouTubeRefresh: true,
  requireAdminSynchronizationConfirmation: true,
  requireAdminPublicationValidation: true,
  toolchainLicenseReviewRequired: true,
  toolchainPublicationClearanceRecorded: false,
});

function itemFileCopies(
  item: z.infer<typeof bundleItemSchema>,
  recreation: VerifiedRecreation,
): Array<{ sourcePath: string; bundlePath: string }> {
  return [
    { sourcePath: recreation.files.midi.sourcePath, bundlePath: item.provenance.midi.bundlePath },
    ...item.arrangement.stems.map((stem, index) => ({
      sourcePath: recreation.stems[index]!.sourcePath,
      bundlePath: stem.bundlePath,
    })),
  ];
}

async function listRegularBundleFiles(root: string, directory = root): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Bundle may not contain symbolic links: ${path.relative(root, entryPath)}`);
    }
    if (entry.isDirectory()) {
      files.push(...await listRegularBundleFiles(root, entryPath));
    } else if (entry.isFile()) {
      files.push(path.relative(root, entryPath).split(path.sep).join("/"));
    } else {
      throw new Error(`Bundle contains an unsupported filesystem entry: ${path.relative(root, entryPath)}`);
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

export async function verifyProductionDraftBundle(directory: string): Promise<ProductionDraftBundleManifest> {
  const manifestPath = path.join(directory, "bundle.json");
  await assertRegularRecreationFiles(directory, [manifestPath]);
  const manifest = productionDraftBundleManifestSchema.parse(
    (await readJson(manifestPath)).value,
  );
  const expectedFiles = new Set(["bundle.json"]);
  const artifactPaths = manifest.items.flatMap((item) => [
    item.provenance.midi,
    ...item.arrangement.stems,
  ]).map((file) => path.resolve(directory, ...file.bundlePath.split("/")));
  await assertRegularRecreationFiles(directory, artifactPaths);
  for (const item of manifest.items) {
    const files: Array<z.infer<typeof artifactFileSchema>> = [
      item.provenance.midi,
      ...item.arrangement.stems,
    ];
    for (const file of files) {
      expectedFiles.add(file.bundlePath);
      const filePath = path.resolve(directory, ...file.bundlePath.split("/"));
      if (!filePath.startsWith(`${path.resolve(directory)}${path.sep}`)) {
        throw new Error(`Bundle path escapes its root: ${file.bundlePath}`);
      }
      const facts = await sha256File(filePath);
      if (facts.bytes !== file.bytes || facts.sha256 !== file.sha256) {
        throw new Error(`Bundle file changed: ${file.bundlePath}`);
      }
    }
    for (const stem of item.arrangement.stems) {
      const wav = inspectPcmWav(await readFile(path.resolve(directory, ...stem.bundlePath.split("/"))));
      if (
        wav.sampleRate !== stem.sampleRate
        || wav.channels !== stem.channels
        || wav.bitsPerSample !== stem.bitsPerSample
        || wav.frameCount !== stem.frameCount
        || wav.durationMs !== stem.durationMs
      ) {
        throw new Error(`Bundled WAV metadata changed: ${stem.bundlePath}`);
      }
    }
  }
  const actualFiles = await listRegularBundleFiles(path.resolve(directory));
  const expected = [...expectedFiles].sort((left, right) => left.localeCompare(right));
  if (JSON.stringify(actualFiles) !== JSON.stringify(expected)) {
    throw new Error("Bundle contains missing, extra, or non-allowlisted files.");
  }
  return manifest;
}

export async function buildProductionDraftBundle(options: ProductionBundleOptions = {}): Promise<{
  status: "created" | "resumed" | "blocked";
  destination: string | null;
  manifest: ProductionDraftBundleManifest | null;
  report: ProductionReadinessReport;
}> {
  const resolved = resolveOptions(options);
  const plan = await planProductionDraftBundle(options);
  if (plan.items.length === 0) {
    return { status: "blocked", destination: null, manifest: null, report: plan.report };
  }
  const items = plan.items.map(({ item }) => item);
  const bundleId = productionBundleId({ sourceInputs: plan.sourceInputs, policy: POLICY, items });
  const destination = path.join(resolved.outputRoot, bundleId);
  try {
    const existing = await verifyProductionDraftBundle(destination);
    if (existing.bundleId !== bundleId) throw new Error("Existing bundle directory has the wrong bundle ID.");
    return { status: "resumed", destination, manifest: existing, report: plan.report };
  } catch (error) {
    if (await stat(destination).then(() => true, () => false)) throw error;
  }
  await mkdir(resolved.outputRoot, { recursive: true });
  const staging = path.join(resolved.outputRoot, `.${bundleId}.staging-${process.pid}-${randomUUID()}`);
  try {
    for (const planned of plan.items) {
      for (const file of itemFileCopies(planned.item, planned.recreation)) {
        const target = path.join(staging, ...file.bundlePath.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(file.sourcePath, target, fsConstants.COPYFILE_EXCL);
      }
    }
    const core = bundleCoreSchema.parse({
      schemaVersion: 1,
      kind: "MUSICUE_PRODUCTION_DRAFT_BUNDLE",
      generatedAt: resolved.now.toISOString(),
      sourceInputs: plan.sourceInputs,
      policy: POLICY,
      items,
      bundleId,
    });
    const manifest = productionDraftBundleManifestSchema.parse({
      ...core,
      manifestFingerprint: productionManifestFingerprint(core),
    });
    await writeFile(path.join(staging, "bundle.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await verifyProductionDraftBundle(staging);
    await rename(staging, destination);
    return { status: "created", destination, manifest, report: plan.report };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function writeProductionReadinessReport(
  report: ProductionReadinessReport,
  filePath: string,
): Promise<void> {
  const parsed = productionReadinessReportSchema.parse(report);
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function recordProductionAudioReview(input: {
  projectRoot?: string;
  recreationRoot?: string;
  audioReviewsPath?: string;
  youtubeVideoId: string;
  reviewedBy: string;
  decision: "APPROVED" | "REJECTED";
  progressivePlaybackReviewed?: boolean;
  synchronizationConfirmed?: boolean;
  reason?: string;
  note?: string;
  now?: Date;
}): Promise<ProductionAudioReviewFile> {
  const resolved = resolveOptions(input);
  const youtubeVideoId = videoIdSchema.parse(input.youtubeVideoId);
  if (
    input.decision === "APPROVED"
    && (input.progressivePlaybackReviewed !== true || input.synchronizationConfirmed !== true)
  ) {
    throw new Error(
      "Approval requires explicit progressive-playback review and synchronization confirmation.",
    );
  }
  const recreation = await verifyReviewedHybridRecreation(
    path.join(resolved.recreationRoot, youtubeVideoId),
  );
  if (recreation.manifest.youtubeVideoId !== youtubeVideoId) {
    throw new Error("Recreation directory and manifest video IDs differ.");
  }
  const existingPayload = await optionalJson(resolved.audioReviewsPath);
  const existing = existingPayload
    ? productionAudioReviewFileSchema.parse(existingPayload.value)
    : productionAudioReviewFileSchema.parse({ schemaVersion: 1, records: [] });
  const duplicate = existing.records.find((record) =>
    record.youtubeVideoId === youtubeVideoId
    && record.artifactFingerprint === recreation.artifactFingerprint);
  if (duplicate) {
    if (duplicate.decision !== input.decision) {
      throw new Error("This exact artifact already has a different immutable review decision.");
    }
    return existing;
  }
  const base = {
    youtubeVideoId,
    artifactFingerprint: recreation.artifactFingerprint,
    reviewedAt: (input.now ?? new Date()).toISOString(),
    reviewedBy: input.reviewedBy,
  };
  const record = productionAudioReviewRecordSchema.parse(input.decision === "APPROVED"
    ? {
        ...base,
        decision: "APPROVED",
        progressivePlaybackReviewed: true,
        synchronizationConfirmed: true,
        ...(input.note ? { note: input.note } : {}),
      }
    : { ...base, decision: "REJECTED", reason: input.reason });
  const updated = productionAudioReviewFileSchema.parse({
    schemaVersion: 1,
    records: [...existing.records, record].sort((left, right) =>
      left.youtubeVideoId.localeCompare(right.youtubeVideoId)
        || left.reviewedAt.localeCompare(right.reviewedAt)),
  });
  await mkdir(path.dirname(resolved.audioReviewsPath), { recursive: true });
  const temporary = `${resolved.audioReviewsPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(updated, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, resolved.audioReviewsPath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return updated;
}
