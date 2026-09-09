import { createHash } from "node:crypto";

import { productConfig } from "@/config/product";
import type { PrivateLibraryInventory } from "@/lib/catalog/private-library-inventory";
import { privateLibraryIgnoreViewThresholdsEnabled } from "@/lib/catalog/private-library-local-policy";
import type { PrivateLibrarySeparationCheckpoint } from "@/lib/catalog/private-library-separation";
import { meetsPopularityPublicationPolicy } from "@/lib/catalog/popularity-policy";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  reviewMatchesCandidateIdentity,
  YOUTUBE_CORPUS_RETENTION_MS,
  type ReviewedYouTubeCorpusFile,
} from "@/lib/catalog/youtube-corpus";
import type { PrivateLibraryYouTubeEvidence } from "@/lib/server/private-library-youtube-evidence";

export const BULK_PRIVATE_LIBRARY_PACK = {
  slug: "private-library",
  title: "Private Library",
  description: "Review-approved recordings separated locally for private MusiCue play.",
} as const;

export type BulkPrivateLibraryExclusionReason =
  | "MISSING_YOUTUBE_EVIDENCE"
  | "DUPLICATE_YOUTUBE_EVIDENCE"
  | "YOUTUBE_SOURCE_MISMATCH"
  | "YOUTUBE_EVIDENCE_STALE"
  | "YOUTUBE_NOT_PUBLIC"
  | "YOUTUBE_STATS_UNAVAILABLE"
  | "MISSING_REVIEW"
  | "REJECTED_REVIEW"
  | "YOUTUBE_IDENTITY_CHANGED"
  | "CATALOGUE_EVIDENCE_CHANGED"
  | "POPULARITY_THRESHOLD"
  | "MISSING_VALID_CHECKPOINT"
  | "AMBIGUOUS_VALID_CHECKPOINT"
  | "CHECKPOINT_SOURCE_MISMATCH"
  | "SOURCE_FILE_CHANGED"
  | "DATABASE_ERROR";

export type BulkPrivateLibraryExclusion = {
  youtubeVideoId: string;
  reason: BulkPrivateLibraryExclusionReason;
};

type ApprovedReview = Extract<
  ReviewedYouTubeCorpusFile["records"][number],
  { decision: "APPROVED" }
>;

export type BulkPrivateLibrarySeedTrack = {
  youtubeVideoId: string;
  inventory: PrivateLibraryInventory["entries"][number];
  youtube: NonNullable<PrivateLibraryYouTubeEvidence["entries"][number]["youtube"]>;
  review: ApprovedReview;
  checkpoint: PrivateLibrarySeparationCheckpoint;
};

export type BulkPrivateLibrarySeedPlan = {
  tracks: BulkPrivateLibrarySeedTrack[];
  exclusions: BulkPrivateLibraryExclusion[];
};

function sourcesMatch(
  left: PrivateLibraryInventory["entries"][number]["source"],
  right: PrivateLibraryInventory["entries"][number]["source"],
): boolean {
  return left.relativePath === right.relativePath
    && left.sha256 === right.sha256
    && left.bytes === right.bytes
    && left.extension === right.extension
    && left.sampleRateHz === right.sampleRateHz
    && left.channels === right.channels
    && Math.abs(left.durationSeconds - right.durationSeconds) < 0.000_001
    && Math.abs(left.excerptStartSeconds - right.excerptStartSeconds) < 1 / 44_100;
}

function usableYouTubeEvidence(
  fetchedAt: string,
  now: Date,
  retentionMs: number,
): boolean {
  const fetchedAtMs = Date.parse(fetchedAt);
  const nowMs = now.valueOf();
  return Number.isFinite(fetchedAtMs)
    && fetchedAtMs <= nowMs + 5 * 60 * 1_000
    && nowMs - fetchedAtMs <= retentionMs;
}

function latestCheckpoint(
  checkpoints: readonly PrivateLibrarySeparationCheckpoint[],
): PrivateLibrarySeparationCheckpoint | undefined {
  return [...checkpoints].sort((left, right) =>
    right.completedAt.localeCompare(left.completedAt)
      || right.inputFingerprint.localeCompare(left.inputFingerprint))[0];
}

/**
 * Produces the fail-closed intersection that is allowed to reach the private
 * database. Asset bytes are deliberately verified by the CLI before its
 * checkpoints are passed here.
 */
export function planBulkPrivateLibrarySeed(input: {
  inventory: PrivateLibraryInventory;
  youtubeEvidence: PrivateLibraryYouTubeEvidence;
  reviewed: ReviewedYouTubeCorpusFile;
  validCheckpoints: readonly PrivateLibrarySeparationCheckpoint[];
  now?: Date;
  evidenceRetentionMs?: number;
  ignoreViewThresholds?: boolean;
  catalogueReviewIsCurrent?: (
    review: ApprovedReview,
    inventory: PrivateLibraryInventory["entries"][number],
  ) => boolean;
}): BulkPrivateLibrarySeedPlan {
  const now = input.now ?? new Date();
  const retentionMs = input.evidenceRetentionMs ?? YOUTUBE_CORPUS_RETENTION_MS;
  const evidenceByVideoId = new Map<string, PrivateLibraryYouTubeEvidence["entries"]>();
  for (const entry of input.youtubeEvidence.entries) {
    const existing = evidenceByVideoId.get(entry.youtubeVideoId) ?? [];
    existing.push(entry);
    evidenceByVideoId.set(entry.youtubeVideoId, existing);
  }
  const reviewByVideoId = new Map(
    input.reviewed.records.map((record) => [record.identity.videoId, record] as const),
  );
  const checkpointsByVideoId = new Map<string, PrivateLibrarySeparationCheckpoint[]>();
  for (const checkpoint of input.validCheckpoints) {
    const existing = checkpointsByVideoId.get(checkpoint.youtubeVideoId) ?? [];
    existing.push(checkpoint);
    checkpointsByVideoId.set(checkpoint.youtubeVideoId, existing);
  }

  const tracks: BulkPrivateLibrarySeedTrack[] = [];
  const exclusions: BulkPrivateLibraryExclusion[] = [];
  const exclude = (youtubeVideoId: string, reason: BulkPrivateLibraryExclusionReason) => {
    exclusions.push({ youtubeVideoId, reason });
  };

  for (const inventory of input.inventory.entries) {
    const videoId = inventory.youtubeVideoId;
    const evidenceEntries = evidenceByVideoId.get(videoId) ?? [];
    if (evidenceEntries.length === 0 || evidenceEntries[0]?.youtube === null) {
      exclude(videoId, "MISSING_YOUTUBE_EVIDENCE");
      continue;
    }
    if (evidenceEntries.length !== 1) {
      exclude(videoId, "DUPLICATE_YOUTUBE_EVIDENCE");
      continue;
    }
    const evidenceEntry = evidenceEntries[0];
    const youtube = evidenceEntry?.youtube;
    if (!evidenceEntry || !youtube) {
      exclude(videoId, "MISSING_YOUTUBE_EVIDENCE");
      continue;
    }
    if (!sourcesMatch(inventory.source, evidenceEntry.source)) {
      exclude(videoId, "YOUTUBE_SOURCE_MISMATCH");
      continue;
    }
    if (!usableYouTubeEvidence(youtube.fetchedAt, now, retentionMs)) {
      exclude(videoId, "YOUTUBE_EVIDENCE_STALE");
      continue;
    }
    if (youtube.publicAvailability.privacyStatus !== "public") {
      exclude(videoId, "YOUTUBE_NOT_PUBLIC");
      continue;
    }
    if (!youtube.publicAvailability.publicStatsViewable) {
      exclude(videoId, "YOUTUBE_STATS_UNAVAILABLE");
      continue;
    }

    const review = reviewByVideoId.get(videoId);
    if (!review) {
      exclude(videoId, "MISSING_REVIEW");
      continue;
    }
    if (review.decision !== "APPROVED") {
      exclude(videoId, "REJECTED_REVIEW");
      continue;
    }
    if (!reviewMatchesCandidateIdentity(review, {
      videoId,
      videoTitle: youtube.videoTitle,
      channelId: youtube.channelId,
    })) {
      exclude(videoId, "YOUTUBE_IDENTITY_CHANGED");
      continue;
    }
    if (input.catalogueReviewIsCurrent && !input.catalogueReviewIsCurrent(review, inventory)) {
      exclude(videoId, "CATALOGUE_EVIDENCE_CHANGED");
      continue;
    }
    if (!input.ignoreViewThresholds && !meetsPopularityPublicationPolicy({
      releaseYear: review.song.releaseYear,
      videoViews: BigInt(youtube.viewCount),
    })) {
      exclude(videoId, "POPULARITY_THRESHOLD");
      continue;
    }

    const candidateCheckpoints = checkpointsByVideoId.get(videoId) ?? [];
    if (candidateCheckpoints.length === 0) {
      exclude(videoId, "MISSING_VALID_CHECKPOINT");
      continue;
    }
    const sourceMatched = candidateCheckpoints.filter((checkpoint) =>
      sourcesMatch(inventory.source, checkpoint.source));
    if (sourceMatched.length > 1) {
      exclude(videoId, "AMBIGUOUS_VALID_CHECKPOINT");
      continue;
    }
    const checkpoint = latestCheckpoint(sourceMatched);
    if (!checkpoint) {
      exclude(videoId, "CHECKPOINT_SOURCE_MISMATCH");
      continue;
    }

    tracks.push({ youtubeVideoId: videoId, inventory, youtube, review, checkpoint });
  }

  tracks.sort((left, right) => {
    const leftArtist = normalizeCatalogueText(left.review.song.artist);
    const rightArtist = normalizeCatalogueText(right.review.song.artist);
    return leftArtist.localeCompare(rightArtist)
      || normalizeCatalogueText(left.review.song.title)
        .localeCompare(normalizeCatalogueText(right.review.song.title))
      || left.youtubeVideoId.localeCompare(right.youtubeVideoId);
  });
  return { tracks, exclusions };
}

export { privateLibraryIgnoreViewThresholdsEnabled };

export function bulkPrivateLibraryDatabaseKeys(youtubeVideoId: string): {
  songSlug: string;
  arrangementPublicKey: string;
} {
  if (!/^[A-Za-z0-9_-]{11}$/u.test(youtubeVideoId)) {
    throw new Error("A valid YouTube video ID is required.");
  }
  const digest = createHash("sha256")
    .update("musicue-private-library-db-v1\0", "utf8")
    .update(youtubeVideoId, "utf8")
    .digest("hex")
    .slice(0, 24);
  return {
    songSlug: `youtube-${digest}`,
    arrangementPublicKey: `private-youtube-${digest}`,
  };
}

/**
 * Identifies the complete gameplay revision, not just its separated audio.
 * Any reviewed answer, hint, difficulty, or scoring change therefore creates
 * a new revision instead of silently changing an existing attempt.
 */
export function bulkPrivateLibraryRevisionFingerprint(
  track: BulkPrivateLibrarySeedTrack,
): string {
  const song = track.review.song;
  const aliases = (values: readonly string[]) => [...new Set(
    values.map((value) => normalizeCatalogueText(value)).filter(Boolean),
  )].sort((left, right) => left.localeCompare(right));
  const snapshot = {
    contract: "musicue-private-gameplay-revision-v1",
    audioInputFingerprint: track.checkpoint.inputFingerprint,
    approvalFingerprint: track.review.identity.approvalFingerprint,
    song: {
      title: normalizeCatalogueText(song.title),
      artist: normalizeCatalogueText(song.artist),
      album: song.album ? normalizeCatalogueText(song.album) : null,
      releaseYear: song.releaseYear,
      releaseYearEvidenceUrl: song.releaseYearEvidenceUrl,
      titleAliases: aliases(song.titleAliases),
      artistAliases: aliases(song.artistAliases),
      genres: aliases(song.genres),
      difficulty: song.difficulty,
    },
    scoring: productConfig.scoring,
    hints: genericPrivateLibraryHints(song),
  };
  return createHash("sha256")
    .update(JSON.stringify(snapshot), "utf8")
    .digest("hex");
}

export type GenericPrivateLibraryHint = {
  position: 1 | 2 | 3;
  type: "ERA" | "FACT";
  content: string;
  penalty: number;
};

export function genericPrivateLibraryHints(song: ApprovedReview["song"]): [
  GenericPrivateLibraryHint,
  GenericPrivateLibraryHint,
  GenericPrivateLibraryHint,
] {
  const decade = Math.floor(song.releaseYear / 10) * 10;
  const titleWords = song.title
    .normalize("NFKC")
    .trim()
    .split(/\s+/u)
    .filter(Boolean).length;
  const artistInitial = Array.from(song.artist.trim())[0]?.toLocaleUpperCase("und");
  if (!artistInitial) throw new Error("A reviewed artist must have a visible initial.");
  const penalty = productConfig.scoring.defaultHintPenalty;
  return [
    {
      position: 1,
      type: "ERA",
      content: `The song was released in the ${decade}s.`,
      penalty,
    },
    {
      position: 2,
      type: "FACT",
      content: `The title contains ${titleWords} ${titleWords === 1 ? "word" : "words"}.`,
      penalty,
    },
    {
      position: 3,
      type: "FACT",
      content: `The artist name starts with “${artistInitial}”.`,
      penalty,
    },
  ];
}

export const LEGACY_PRIVATE_LIBRARY_PUBLIC_KEYS = [
  "private-blinding-lights",
  "private-shape-of-you",
  "private-uptown-funk",
  "private-bad-guy",
  "private-as-it-was",
] as const;

export function isLegacyPrivateLibraryArrangement(input: {
  publicKey: string;
  stemStorageKeys: readonly string[];
}): boolean {
  return (LEGACY_PRIVATE_LIBRARY_PUBLIC_KEYS as readonly string[]).includes(input.publicKey)
    && input.stemStorageKeys.length > 0
    && input.stemStorageKeys.every((storageKey) => storageKey.startsWith("private/v1/"));
}
