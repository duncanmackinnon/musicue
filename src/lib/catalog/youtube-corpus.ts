import { createHash } from "node:crypto";

import { z } from "zod";

import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import { meetsPopularityPublicationPolicy } from "@/lib/catalog/popularity-policy";

export const YOUTUBE_CORPUS_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/u;
const decimalCountPattern = /^(?:0|[1-9]\d*)$/u;
const sha256Pattern = /^[a-f\d]{64}$/u;

const httpUrlSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "URL must use HTTP or HTTPS");

const regionalChartSourceSchema = z.object({
  discoveryMethod: z.literal("YOUTUBE_DATA_API_REGIONAL_CHART"),
  regionCode: z.string().regex(/^[A-Z]{2}$/u),
  videoCategoryId: z.literal("10"),
}).strict();

const publicPlaylistSourceSchema = z.object({
  discoveryMethod: z.literal("YOUTUBE_PUBLIC_PLAYLIST"),
  playlistId: z.string().trim().min(1).max(200),
}).strict();

export const youtubeCorpusSourceSchema = z.discriminatedUnion(
  "discoveryMethod",
  [regionalChartSourceSchema, publicPlaylistSourceSchema],
);

const regionalChartSourceRefSchema = regionalChartSourceSchema.extend({
  rank: z.number().int().positive(),
}).strict();

const publicPlaylistSourceRefSchema = publicPlaylistSourceSchema.extend({
  rank: z.number().int().positive(),
}).strict();

export const youtubeCorpusSourceRefSchema = z.discriminatedUnion(
  "discoveryMethod",
  [regionalChartSourceRefSchema, publicPlaylistSourceRefSchema],
);

export type YouTubeCorpusSourceRef = z.infer<typeof youtubeCorpusSourceRefSchema>;

function sourceRefKey(source: z.infer<typeof youtubeCorpusSourceRefSchema>): string {
  return source.discoveryMethod === "YOUTUBE_DATA_API_REGIONAL_CHART"
    ? `${source.discoveryMethod}:${source.regionCode}:${source.videoCategoryId}:${source.rank}`
    : `${source.discoveryMethod}:${source.playlistId}:${source.rank}`;
}

/**
 * A discovered candidate contains only facts returned by YouTube. In
 * particular, upload time is not a song release year, and the video title is
 * not parsed into a canonical song title or artist here.
 */
export const discoveredYouTubeCorpusCandidateSchema = z.object({
  videoId: z.string().regex(videoIdPattern),
  videoTitle: z.string().trim().min(1).max(1_000),
  channelId: z.string().trim().min(1).max(200),
  channelTitle: z.string().trim().min(1).max(500),
  viewCount: z.string().regex(decimalCountPattern),
  durationSeconds: z.number().int().nonnegative(),
  fetchedAt: z.string().datetime({ offset: true }),
  hydrationMethod: z.literal("YOUTUBE_DATA_API_V3"),
  sourceRefs: z.array(youtubeCorpusSourceRefSchema).min(1),
  // Absence is data, never an invitation to synthesize a value.
  publishedAt: z.string().datetime({ offset: true }).nullable().optional(),
  categoryId: z.string().regex(decimalCountPattern).nullable().optional(),
  privacyStatus: z.enum(["private", "public", "unlisted"]).nullable().optional(),
  uploadStatus: z.enum([
    "deleted",
    "failed",
    "processed",
    "rejected",
    "uploaded",
  ]).nullable().optional(),
  embeddable: z.boolean().nullable().optional(),
}).strict().superRefine((candidate, context) => {
  const seen = new Set<string>();
  for (const [index, source] of candidate.sourceRefs.entries()) {
    const key = sourceRefKey(source);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["sourceRefs", index],
        message: "Source references must be unique within a candidate.",
      });
    }
    seen.add(key);
  }
});

export type DiscoveredYouTubeCorpusCandidate = z.infer<
  typeof discoveredYouTubeCorpusCandidateSchema
>;

export type YouTubeCorpusDuplicate = {
  field: "videoId" | "slug" | "songIdentity";
  value: string;
  indexes: number[];
};

function duplicatesFor(
  field: YouTubeCorpusDuplicate["field"],
  values: readonly (string | null)[],
): YouTubeCorpusDuplicate[] {
  const positions = new Map<string, number[]>();
  values.forEach((value, index) => {
    if (value === null) return;
    const existing = positions.get(value);
    if (existing) existing.push(index);
    else positions.set(value, [index]);
  });
  return [...positions.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([value, indexes]) => ({ field, value, indexes }));
}

export function findDuplicateDiscoveredYouTubeCandidates(
  candidates: readonly Pick<DiscoveredYouTubeCorpusCandidate, "videoId">[],
): YouTubeCorpusDuplicate[] {
  return duplicatesFor("videoId", candidates.map((candidate) => candidate.videoId));
}

export const discoveredYouTubeCorpusSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  provider: z.literal("YOUTUBE"),
  generatedAt: z.string().datetime({ offset: true }),
  sources: z.array(youtubeCorpusSourceSchema).min(1),
  candidates: z.array(discoveredYouTubeCorpusCandidateSchema),
}).strict().superRefine((snapshot, context) => {
  for (const duplicate of findDuplicateDiscoveredYouTubeCandidates(snapshot.candidates)) {
    context.addIssue({
      code: "custom",
      path: ["candidates", duplicate.indexes[1] ?? 0, "videoId"],
      message: `Duplicate YouTube video ID: ${duplicate.value}`,
    });
  }
});

export type DiscoveredYouTubeCorpusSnapshot = z.infer<
  typeof discoveredYouTubeCorpusSnapshotSchema
>;

export type YouTubeApprovalIdentity = Pick<
  DiscoveredYouTubeCorpusCandidate,
  "videoId" | "videoTitle" | "channelId"
>;

/** Hashes exact observed identity fields; view counts intentionally do not invalidate review. */
export function youtubeApprovalFingerprint(identity: YouTubeApprovalIdentity): string {
  const framed = [identity.videoId, identity.videoTitle, identity.channelId]
    .map((value) => `${Buffer.byteLength(value, "utf8")}:${value}`)
    .join("|");
  return createHash("sha256")
    .update("musicue-youtube-approval-v1\0", "utf8")
    .update(framed, "utf8")
    .digest("hex");
}

export const reviewedYouTubeIdentitySchema = z.object({
  videoId: z.string().regex(videoIdPattern),
  videoTitle: z.string().trim().min(1).max(1_000),
  channelId: z.string().trim().min(1).max(200),
  approvalFingerprint: z.string().regex(sha256Pattern),
}).strict().superRefine((identity, context) => {
  const expected = youtubeApprovalFingerprint(identity);
  if (identity.approvalFingerprint !== expected) {
    context.addIssue({
      code: "custom",
      path: ["approvalFingerprint"],
      message: "Approval fingerprint does not match the reviewed YouTube identity.",
    });
  }
});

const reviewedSongSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().min(1).max(200).nullable().optional(),
  releaseYear: z.number().int().min(1000).max(3000),
  releaseYearEvidenceUrl: httpUrlSchema,
  titleAliases: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  artistAliases: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  genres: z.array(z.string().trim().min(1).max(64)).min(1).max(10),
  difficulty: z.enum(["EASY", "MEDIUM", "HARD"]).default("MEDIUM"),
}).strict().superRefine((song, context) => {
  const aliasGroups = [
    { path: "titleAliases", primary: song.title, values: song.titleAliases },
    { path: "artistAliases", primary: song.artist, values: song.artistAliases },
  ] as const;
  for (const group of aliasGroups) {
    const seen = new Set([normalizeCatalogueText(group.primary)]);
    for (const [index, value] of group.values.entries()) {
      const normalized = normalizeCatalogueText(value);
      if (!normalized || seen.has(normalized)) {
        context.addIssue({
          code: "custom",
          path: [group.path, index],
          message: `${group.path} must be semantically unique and must not duplicate the display value.`,
        });
      }
      seen.add(normalized);
    }
  }
});

const reviewBaseSchema = z.object({
  identity: reviewedYouTubeIdentitySchema,
  reviewedAt: z.string().datetime({ offset: true }),
  reviewedBy: z.string().trim().min(1).max(200).optional(),
});

export const manualCatalogueEvidenceBindingSchema = z.object({
  kind: z.literal("MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1"),
  appleTrackId: z.number().int().positive().safe(),
  musicBrainzRecordingId: z.string().uuid(),
  pendingItemFingerprint: z.string().regex(sha256Pattern),
  pendingOptionFingerprint: z.string().regex(sha256Pattern),
  selectedEvidenceFingerprint: z.string().regex(sha256Pattern),
}).strict();

export type ManualCatalogueEvidenceBinding = z.infer<
  typeof manualCatalogueEvidenceBindingSchema
>;

const approvedYouTubeCorpusRecordSchema = reviewBaseSchema.extend({
  decision: z.literal("APPROVED"),
  associationConfirmed: z.literal(true),
  associationNote: z.string().trim().min(1).max(2_000).optional(),
  evidenceBinding: manualCatalogueEvidenceBindingSchema.optional(),
  song: reviewedSongSchema,
}).strict();

const rejectedYouTubeCorpusRecordSchema = reviewBaseSchema.extend({
  decision: z.literal("REJECTED"),
  reason: z.string().trim().min(1).max(2_000),
}).strict();

export const reviewedYouTubeCorpusRecordSchema = z.discriminatedUnion(
  "decision",
  [approvedYouTubeCorpusRecordSchema, rejectedYouTubeCorpusRecordSchema],
);

export type ReviewedYouTubeCorpusRecord = z.infer<
  typeof reviewedYouTubeCorpusRecordSchema
>;

type ApprovedYouTubeCorpusRecord = Extract<
  ReviewedYouTubeCorpusRecord,
  { decision: "APPROVED" }
>;

/**
 * Binds downstream rights/revision work to both the selected-video identity and
 * the complete reviewed catalogue metadata. Unlike `youtubeApprovalFingerprint`,
 * any title, artist, release evidence, alias, genre, or difficulty edit changes
 * this digest and requires a new explicit downstream decision.
 */
export function reviewedCatalogueApprovalFingerprint(
  review: Pick<ApprovedYouTubeCorpusRecord, "identity" | "song"> & {
    evidenceBinding?: ManualCatalogueEvidenceBinding | null;
  },
): string {
  const framed = {
    youtube: {
      videoId: review.identity.videoId,
      videoTitle: review.identity.videoTitle,
      channelId: review.identity.channelId,
      approvalFingerprint: review.identity.approvalFingerprint,
    },
    evidenceBinding: review.evidenceBinding ?? null,
    song: {
      slug: review.song.slug,
      title: review.song.title,
      artist: review.song.artist,
      album: review.song.album ?? null,
      releaseYear: review.song.releaseYear,
      releaseYearEvidenceUrl: review.song.releaseYearEvidenceUrl,
      titleAliases: review.song.titleAliases,
      artistAliases: review.song.artistAliases,
      genres: review.song.genres,
      difficulty: review.song.difficulty,
    },
  };
  return createHash("sha256")
    .update("musicue-reviewed-catalogue-approval-v2\0", "utf8")
    .update(JSON.stringify(framed), "utf8")
    .digest("hex");
}

export function findDuplicateReviewedYouTubeRecords(
  records: readonly ReviewedYouTubeCorpusRecord[],
): YouTubeCorpusDuplicate[] {
  const approved = records.map((record) => record.decision === "APPROVED" ? record.song : null);
  return [
    ...duplicatesFor("videoId", records.map((record) => record.identity.videoId)),
    ...duplicatesFor("slug", approved.map((song) => song?.slug ?? null)),
    ...duplicatesFor("songIdentity", approved.map((song) => song
      ? `${normalizeCatalogueText(song.title)}\0${normalizeCatalogueText(song.artist)}`
      : null)),
  ];
}

export const reviewedYouTubeCorpusFileSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(reviewedYouTubeCorpusRecordSchema),
}).strict().superRefine((file, context) => {
  for (const duplicate of findDuplicateReviewedYouTubeRecords(file.records)) {
    context.addIssue({
      code: "custom",
      path: ["records", duplicate.indexes[1] ?? 0],
      message: `Duplicate ${duplicate.field}: ${duplicate.value}`,
    });
  }
});

export type ReviewedYouTubeCorpusFile = z.infer<
  typeof reviewedYouTubeCorpusFileSchema
>;

export type YouTubeReviewInvalidationReason =
  | "VIDEO_ID_CHANGED"
  | "VIDEO_TITLE_CHANGED"
  | "CHANNEL_ID_CHANGED";

export function youtubeReviewInvalidationReason(
  review: Pick<ReviewedYouTubeCorpusRecord, "identity">,
  candidate: YouTubeApprovalIdentity,
): YouTubeReviewInvalidationReason | null {
  if (review.identity.videoId !== candidate.videoId) return "VIDEO_ID_CHANGED";
  if (review.identity.videoTitle !== candidate.videoTitle) return "VIDEO_TITLE_CHANGED";
  if (review.identity.channelId !== candidate.channelId) return "CHANNEL_ID_CHANGED";
  return review.identity.approvalFingerprint === youtubeApprovalFingerprint(candidate)
    ? null
    : "VIDEO_TITLE_CHANGED";
}

export function reviewMatchesCandidateIdentity(
  review: Pick<ReviewedYouTubeCorpusRecord, "identity">,
  candidate: YouTubeApprovalIdentity,
): boolean {
  return youtubeReviewInvalidationReason(review, candidate) === null;
}

export type ReviewedYouTubePopularityEligibility =
  | { eligible: true; viewCount: bigint }
  | {
    eligible: false;
    reason: "REJECTED" | "IDENTITY_CHANGED" | "POPULARITY_THRESHOLD";
  };

export function reviewedYouTubePopularityEligibility(
  review: ReviewedYouTubeCorpusRecord,
  candidate: DiscoveredYouTubeCorpusCandidate,
): ReviewedYouTubePopularityEligibility {
  if (review.decision !== "APPROVED") {
    return { eligible: false, reason: "REJECTED" };
  }
  if (!reviewMatchesCandidateIdentity(review, candidate)) {
    return { eligible: false, reason: "IDENTITY_CHANGED" };
  }
  const viewCount = BigInt(candidate.viewCount);
  return meetsPopularityPublicationPolicy({
    releaseYear: review.song.releaseYear,
    videoViews: viewCount,
  })
    ? { eligible: true, viewCount }
    : { eligible: false, reason: "POPULARITY_THRESHOLD" };
}

export function reviewedCandidateMeetsPopularityPolicy(
  review: ReviewedYouTubeCorpusRecord,
  candidate: DiscoveredYouTubeCorpusCandidate,
): boolean {
  return reviewedYouTubePopularityEligibility(review, candidate).eligible;
}
