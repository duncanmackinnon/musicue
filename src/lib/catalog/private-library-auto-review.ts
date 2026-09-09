import { createHash } from "node:crypto";

import { z } from "zod";

import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  deriveIdentitySearchQueries,
  privateLibraryIdentitySuggestionsSchema,
  scoreIdentitySuggestion,
  type IdentitySuggestionCandidate,
  type PrivateLibraryIdentitySuggestions,
} from "@/lib/catalog/private-library-identity-suggestions";
import {
  privateLibraryMusicBrainzEvidenceSchema,
  type MusicBrainzReleaseMatch,
  type PrivateLibraryMusicBrainzEvidence,
} from "@/lib/catalog/private-library-musicbrainz-evidence";
import {
  reviewedYouTubeCorpusFileSchema,
  type ReviewedYouTubeCorpusFile,
  type ReviewedYouTubeCorpusRecord,
  youtubeApprovalFingerprint,
} from "@/lib/catalog/youtube-corpus";
import {
  privateLibraryYouTubeEvidenceSchema,
  type PrivateLibraryYouTubeEvidence,
} from "@/lib/server/private-library-youtube-evidence";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const AUTOMATIC_EXACT_REVIEWERS = new Set([
  "MusiCue deterministic exact-match importer v1",
  "MusiCue deterministic MusicBrainz exact-match importer v2",
]);
export const EXACT_REVIEWER = "MusiCue deterministic MusicBrainz exact-match importer v3";

export function isAutomaticExactPrivateLibraryReview(
  record: Pick<ReviewedYouTubeCorpusRecord, "reviewedBy">,
): boolean {
  return record.reviewedBy === EXACT_REVIEWER
    || AUTOMATIC_EXACT_REVIEWERS.has(record.reviewedBy ?? "");
}

export type PrivateLibraryAutoReviewResult = {
  reviewed: ReviewedYouTubeCorpusFile;
  approved: number;
  preserved: number;
  unresolved: Array<{
    youtubeVideoId: string;
    reason:
      | "YOUTUBE_EVIDENCE_MISSING"
      | "YOUTUBE_NOT_PUBLIC"
      | "SUGGESTIONS_NOT_BOUND"
      | "IDENTITY_CHANGED"
      | "NO_EXACT_MATCH"
      | "AMBIGUOUS_EXACT_MATCH"
      | "MUSICBRAINZ_EVIDENCE_MISSING"
      | "MUSICBRAINZ_EVIDENCE_NOT_BOUND"
      | "MUSICBRAINZ_IDENTITY_CHANGED"
      | "MUSICBRAINZ_NO_EXACT_MATCH"
      | "MUSICBRAINZ_RELEASE_DATE_MISSING"
      | "MUSICBRAINZ_RELEASE_GROUP_MISSING"
      | "MUSICBRAINZ_INCOMPLETE_RELEASE_EVIDENCE"
      | "MUSICBRAINZ_RELEASE_DATE_CONFLICT"
      | "RELEASE_YEAR_INVALID"
      | "GENRE_MISSING"
      | "DUPLICATE_SONG_IDENTITY";
  }>;
};

const canonicalIdentity = (candidate: IdentitySuggestionCandidate) =>
  `${normalizeCatalogueText(candidate.apple.trackName)}\0${normalizeCatalogueText(candidate.apple.artistName)}`;

function exactCandidate(
  candidate: IdentitySuggestionCandidate,
  sourceFilenameTerm: string,
  youtubeVideoTitle: string,
): boolean {
  const recomputed = scoreIdentitySuggestion(
    candidate.apple,
    sourceFilenameTerm,
    youtubeVideoTitle,
  );
  return candidate.confidence === "HIGH"
    && recomputed.confidence === "HIGH"
    && candidate.score === recomputed.score
    && JSON.stringify(candidate.reasons) === JSON.stringify(recomputed.reasons)
    && JSON.stringify(candidate.exactAgreement) === JSON.stringify(recomputed.exactAgreement);
}

function earliestCandidate(
  candidates: readonly IdentitySuggestionCandidate[],
): IdentitySuggestionCandidate {
  return [...candidates].sort((left, right) =>
    left.apple.releaseDate.localeCompare(right.apple.releaseDate)
      || left.apple.trackId - right.apple.trackId)[0] as IdentitySuggestionCandidate;
}

const stableSongSlug = (videoId: string) =>
  `youtube-${createHash("sha256").update(videoId, "utf8").digest("hex").slice(0, 24)}`;

function createApprovedRecord(input: {
  youtube: NonNullable<PrivateLibraryYouTubeEvidence["entries"][number]["youtube"]>;
  candidate: IdentitySuggestionCandidate;
  releaseMatch: MusicBrainzReleaseMatch;
  reviewedAt: string;
}): ReviewedYouTubeCorpusRecord {
  const { youtube, candidate, releaseMatch, reviewedAt } = input;
  return {
    identity: {
      videoId: youtube.videoId,
      videoTitle: youtube.videoTitle,
      channelId: youtube.channelId,
      approvalFingerprint: youtubeApprovalFingerprint({
        videoId: youtube.videoId,
        videoTitle: youtube.videoTitle,
        channelId: youtube.channelId,
      }),
    },
    reviewedAt,
    reviewedBy: EXACT_REVIEWER,
    decision: "APPROVED",
    associationConfirmed: true,
    associationNote:
      `Exact normalized title and artist agreement in the source filename, current selected-video title, Apple catalogue track ${candidate.apple.trackId}, and MusicBrainz recording ${releaseMatch.recordingId}; Apple and MusicBrainz release years agree.`,
    song: {
      slug: stableSongSlug(youtube.videoId),
      title: candidate.apple.trackName,
      artist: candidate.apple.artistName,
      album: candidate.apple.collectionName,
      releaseYear: releaseMatch.firstReleaseYear as number,
      releaseYearEvidenceUrl: releaseMatch.evidenceUrl,
      titleAliases: [],
      artistAliases: [],
      genres: [candidate.apple.primaryGenreName as string],
      difficulty: "MEDIUM",
    },
  };
}

/**
 * Converts only deterministic, exact cross-provider agreements into reviewed
 * local records. Fuzzy, conflicting, unavailable, or incomplete entries are
 * returned as unresolved and never enter gameplay.
 */
export function buildExactPrivateLibraryReviews(input: {
  suggestions: PrivateLibraryIdentitySuggestions;
  identitySuggestionsSha256: string;
  youtubeEvidence: PrivateLibraryYouTubeEvidence;
  youtubeEvidenceSha256: string;
  musicBrainzEvidence: PrivateLibraryMusicBrainzEvidence;
  existing?: ReviewedYouTubeCorpusFile;
  now?: Date;
}): PrivateLibraryAutoReviewResult {
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(input.suggestions);
  const identitySuggestionsSha256 = sha256Schema.parse(input.identitySuggestionsSha256);
  const youtubeEvidence = privateLibraryYouTubeEvidenceSchema.parse(input.youtubeEvidence);
  const youtubeEvidenceSha256 = sha256Schema.parse(input.youtubeEvidenceSha256);
  const musicBrainzEvidence = privateLibraryMusicBrainzEvidenceSchema.parse(
    input.musicBrainzEvidence,
  );
  if (
    suggestions.youtubeEvidenceSha256 !== youtubeEvidenceSha256
    || suggestions.inventorySha256 !== youtubeEvidence.inventorySha256
  ) {
    throw new Error("Identity suggestions are not bound to the current YouTube evidence and inventory.");
  }
  if (
    musicBrainzEvidence.inventorySha256 !== suggestions.inventorySha256
    || musicBrainzEvidence.youtubeEvidenceSha256 !== youtubeEvidenceSha256
    || musicBrainzEvidence.identitySuggestionsSha256 !== identitySuggestionsSha256
  ) {
    throw new Error(
      "MusicBrainz release evidence is not bound to the current inventory, YouTube evidence, and identity suggestions.",
    );
  }
  const reviewedAt = (input.now ?? new Date()).toISOString();
  const existing = reviewedYouTubeCorpusFileSchema.parse(
    input.existing ?? { schemaVersion: 1, records: [] },
  );
  const youtubeById = new Map(
    youtubeEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const manualRecords = existing.records.filter((record) => {
    if (isAutomaticExactPrivateLibraryReview(record)) {
      return false;
    }
    const current = youtubeById.get(record.identity.videoId)?.youtube;
    return current !== null
      && current !== undefined
      && record.identity.approvalFingerprint === youtubeApprovalFingerprint({
        videoId: current.videoId,
        videoTitle: current.videoTitle,
        channelId: current.channelId,
      });
  });
  const recordsByVideoId = new Map(
    manualRecords.map((record) => [record.identity.videoId, record] as const),
  );
  const protectedVideoIds = new Set(manualRecords.map((record) => record.identity.videoId));
  const unresolved: PrivateLibraryAutoReviewResult["unresolved"] = [];
  const musicBrainzById = new Map(
    musicBrainzEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  let approved = 0;

  for (const suggestion of suggestions.entries) {
    if (recordsByVideoId.has(suggestion.youtubeVideoId)) continue;
    const evidence = youtubeById.get(suggestion.youtubeVideoId);
    if (!evidence?.youtube) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "YOUTUBE_EVIDENCE_MISSING",
      });
      continue;
    }
    if (
      evidence.youtube.publicAvailability.privacyStatus !== "public"
      || !evidence.youtube.publicAvailability.publicStatsViewable
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "YOUTUBE_NOT_PUBLIC",
      });
      continue;
    }
    if (
      suggestion.youtubeEvidenceStatus !== "BOUND"
      || suggestion.youtubeApprovalFingerprint === null
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "SUGGESTIONS_NOT_BOUND",
      });
      continue;
    }
    const currentFingerprint = youtubeApprovalFingerprint({
      videoId: evidence.youtube.videoId,
      videoTitle: evidence.youtube.videoTitle,
      channelId: evidence.youtube.channelId,
    });
    if (suggestion.youtubeApprovalFingerprint !== currentFingerprint) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "IDENTITY_CHANGED",
      });
      continue;
    }
    const sourceFilenameTerm = deriveIdentitySearchQueries({
      relativePath: evidence.source.relativePath,
      videoId: suggestion.youtubeVideoId,
      youtubeVideoTitle: evidence.youtube.videoTitle,
    }).find((query) => query.origins.includes("SOURCE_FILENAME"))?.term;
    if (!sourceFilenameTerm) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "NO_EXACT_MATCH",
      });
      continue;
    }
    const exact = suggestion.candidates.filter((candidate) =>
      exactCandidate(candidate, sourceFilenameTerm, evidence.youtube!.videoTitle));
    if (exact.length === 0) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "NO_EXACT_MATCH",
      });
      continue;
    }
    const byIdentity = new Map<string, IdentitySuggestionCandidate[]>();
    for (const candidate of exact) {
      const key = canonicalIdentity(candidate);
      byIdentity.set(key, [...(byIdentity.get(key) ?? []), candidate]);
    }
    if (byIdentity.size !== 1) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "AMBIGUOUS_EXACT_MATCH",
      });
      continue;
    }
    const candidate = earliestCandidate([...byIdentity.values()][0] ?? []);
    const releaseEvidence = musicBrainzById.get(suggestion.youtubeVideoId);
    if (!releaseEvidence) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_EVIDENCE_MISSING",
      });
      continue;
    }
    if (
      releaseEvidence.sourceSha256 !== suggestion.sourceSha256
      || releaseEvidence.youtubeApprovalFingerprint !== currentFingerprint
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_EVIDENCE_NOT_BOUND",
      });
      continue;
    }
    if (
      releaseEvidence.appleIdentity === null
      || releaseEvidence.appleIdentity.trackId !== candidate.apple.trackId
      || normalizeCatalogueText(releaseEvidence.appleIdentity.title)
        !== normalizeCatalogueText(candidate.apple.trackName)
      || normalizeCatalogueText(releaseEvidence.appleIdentity.artist)
        !== normalizeCatalogueText(candidate.apple.artistName)
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_IDENTITY_CHANGED",
      });
      continue;
    }
    if (releaseEvidence.status === "NO_EXACT_MATCH") {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_NO_EXACT_MATCH",
      });
      continue;
    }
    if (
      releaseEvidence.status === "APPLE_IDENTITY_NOT_EXACT"
      || releaseEvidence.status === "APPLE_IDENTITY_AMBIGUOUS"
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_IDENTITY_CHANGED",
      });
      continue;
    }
    if (releaseEvidence.status === "EXACT_MATCH_MISSING_RELEASE_DATE") {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_RELEASE_DATE_MISSING",
      });
      continue;
    }
    if (releaseEvidence.status === "EXACT_MATCH_MISSING_RELEASE_GROUP") {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_RELEASE_GROUP_MISSING",
      });
      continue;
    }
    if (releaseEvidence.status === "EXACT_MATCH_INCOMPLETE") {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_INCOMPLETE_RELEASE_EVIDENCE",
      });
      continue;
    }
    if (releaseEvidence.status === "RELEASE_DATE_CONFLICT") {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_RELEASE_DATE_CONFLICT",
      });
      continue;
    }
    const releaseMatch = releaseEvidence.selectedRecordingId === null
      ? undefined
      : releaseEvidence.matches.find(
          (match) => match.recordingId === releaseEvidence.selectedRecordingId,
        );
    if (
      releaseEvidence.status !== "MATCHED"
      || !releaseMatch
      || normalizeCatalogueText(releaseMatch.title)
        !== normalizeCatalogueText(candidate.apple.trackName)
      || normalizeCatalogueText(releaseMatch.artistCredit)
        !== normalizeCatalogueText(candidate.apple.artistName)
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_IDENTITY_CHANGED",
      });
      continue;
    }
    const releaseYear = releaseMatch.firstReleaseYear;
    const appleCatalogueYear = Number(candidate.apple.releaseDate.slice(0, 4));
    const selectedVideoUploadYear = Number(evidence.youtube.publishedAt.slice(0, 4));
    if (
      releaseYear !== null
      && (releaseYear !== appleCatalogueYear || releaseYear > selectedVideoUploadYear)
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "MUSICBRAINZ_RELEASE_DATE_CONFLICT",
      });
      continue;
    }
    if (
      releaseYear === null
      || !Number.isInteger(releaseYear)
      || releaseYear < 1900
      || releaseYear > (input.now ?? new Date()).getUTCFullYear() + 1
    ) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "RELEASE_YEAR_INVALID",
      });
      continue;
    }
    if (!candidate.apple.primaryGenreName) {
      unresolved.push({
        youtubeVideoId: suggestion.youtubeVideoId,
        reason: "GENRE_MISSING",
      });
      continue;
    }
    recordsByVideoId.set(
      suggestion.youtubeVideoId,
      createApprovedRecord({
        youtube: evidence.youtube,
        candidate,
        releaseMatch,
        reviewedAt,
      }),
    );
    approved += 1;
  }

  const records = [...recordsByVideoId.values()];
  const bySongIdentity = new Map<string, ReviewedYouTubeCorpusRecord[]>();
  for (const record of records) {
    if (record.decision !== "APPROVED") continue;
    const key = `${normalizeCatalogueText(record.song.title)}\0${normalizeCatalogueText(record.song.artist)}`;
    bySongIdentity.set(key, [...(bySongIdentity.get(key) ?? []), record]);
  }
  for (const duplicates of bySongIdentity.values()) {
    if (duplicates.length < 2) continue;
    const protectedRecord = duplicates.find((record) => protectedVideoIds.has(record.identity.videoId));
    const sorted = [...duplicates].sort((left, right) => {
      if (protectedRecord) {
        if (left.identity.videoId === protectedRecord.identity.videoId) return -1;
        if (right.identity.videoId === protectedRecord.identity.videoId) return 1;
      }
      const leftViews = BigInt(
        youtubeById.get(left.identity.videoId)?.youtube?.viewCount ?? "0",
      );
      const rightViews = BigInt(
        youtubeById.get(right.identity.videoId)?.youtube?.viewCount ?? "0",
      );
      return leftViews === rightViews
        ? left.identity.videoId.localeCompare(right.identity.videoId)
        : leftViews > rightViews ? -1 : 1;
    });
    for (const duplicate of sorted.slice(1)) {
      if (protectedVideoIds.has(duplicate.identity.videoId)) {
        throw new Error("Existing reviewed file contains duplicate canonical song identities.");
      }
      recordsByVideoId.delete(duplicate.identity.videoId);
      approved -= 1;
      unresolved.push({
        youtubeVideoId: duplicate.identity.videoId,
        reason: "DUPLICATE_SONG_IDENTITY",
      });
    }
  }

  const reviewed = reviewedYouTubeCorpusFileSchema.parse({
    schemaVersion: 1,
    records: [...recordsByVideoId.values()].sort((left, right) =>
      left.identity.videoId.localeCompare(right.identity.videoId)),
  });
  return {
    reviewed,
    approved,
    preserved: manualRecords.length,
    unresolved: unresolved.sort((left, right) =>
      left.youtubeVideoId.localeCompare(right.youtubeVideoId)),
  };
}
