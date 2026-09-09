import { createHash } from "node:crypto";

import { isAutomaticExactPrivateLibraryReview } from "./private-library-auto-review";
import type { PrivateLibraryIdentitySuggestions } from "./private-library-identity-suggestions";
import type { PrivateLibraryInventoryEntry } from "./private-library-inventory";
import type { PrivateLibraryMusicBrainzEvidence } from "./private-library-musicbrainz-evidence";
import { normalizeCatalogueText } from "./normalize";
import type { ReviewedYouTubeCorpusRecord } from "./youtube-corpus";

type SuggestionEntry = PrivateLibraryIdentitySuggestions["entries"][number];
type SuggestionCandidate = SuggestionEntry["candidates"][number];
type ReleaseEvidenceEntry = PrivateLibraryMusicBrainzEvidence["entries"][number];
type ReleaseMatch = ReleaseEvidenceEntry["matches"][number];
type ApprovedReview = Extract<ReviewedYouTubeCorpusRecord, { decision: "APPROVED" }>;

export type CatalogueReviewEvidenceReason =
  | "NOT_APPROVED"
  | "AUTOMATIC_REVIEW_MISMATCH"
  | "MANUAL_BINDING_MISSING"
  | "CURRENT_EVIDENCE_MISSING"
  | "CURRENT_EVIDENCE_NOT_BOUND"
  | "SELECTED_EVIDENCE_MISSING"
  | "SELECTED_EVIDENCE_CHANGED"
  | "REVIEWED_METADATA_CHANGED";

export type CatalogueReviewEvidenceStatus =
  | { current: true; kind: "AUTOMATIC" | "MANUAL" }
  | { current: false; reason: CatalogueReviewEvidenceReason };

export function selectedManualCatalogueEvidenceFingerprint(input: {
  sourceSha256: string;
  youtubeApprovalFingerprint: string;
  appleCandidate: SuggestionCandidate;
  musicBrainzMatch: ReleaseMatch;
}): string {
  return createHash("sha256")
    .update("musicue-manual-catalogue-selected-evidence-v1\0", "utf8")
    .update(JSON.stringify({
      sourceSha256: input.sourceSha256,
      youtubeApprovalFingerprint: input.youtubeApprovalFingerprint,
      appleCandidate: input.appleCandidate,
      musicBrainzMatch: input.musicBrainzMatch,
    }), "utf8")
    .digest("hex");
}

function comparableApprovedReview(review: ApprovedReview): unknown {
  return {
    identity: review.identity,
    decision: review.decision,
    associationConfirmed: review.associationConfirmed,
    associationNote: review.associationNote ?? null,
    evidenceBinding: review.evidenceBinding ?? null,
    song: review.song,
  };
}

function reviewedSongMatchesManualSelection(input: {
  review: ApprovedReview;
  appleCandidate: SuggestionCandidate;
  musicBrainzMatch: ReleaseMatch;
}): boolean {
  const { review, appleCandidate, musicBrainzMatch } = input;
  const genre = appleCandidate.apple.primaryGenreName;
  return normalizeCatalogueText(appleCandidate.apple.trackName)
      === normalizeCatalogueText(musicBrainzMatch.title)
    && normalizeCatalogueText(appleCandidate.apple.artistName)
      === normalizeCatalogueText(musicBrainzMatch.artistCredit)
    && review.song.title.normalize("NFKC").trim()
      === musicBrainzMatch.title.normalize("NFKC").trim()
    && review.song.artist.normalize("NFKC").trim()
      === musicBrainzMatch.artistCredit.normalize("NFKC").trim()
    && (review.song.album ?? null) === appleCandidate.apple.collectionName
    && musicBrainzMatch.firstReleaseYear !== null
    && review.song.releaseYear === musicBrainzMatch.firstReleaseYear
    && review.song.releaseYearEvidenceUrl === musicBrainzMatch.evidenceUrl
    && genre !== null
    && review.song.genres.length === 1
    && review.song.genres[0] === genre;
}

/**
 * One fail-closed definition of whether an approved catalogue row is still
 * backed by the current evidence. Automatic approvals are compared with the
 * freshly rebuilt deterministic result. Manual approvals must name and hash
 * the exact Apple/MusicBrainz pair the operator selected.
 */
export function catalogueReviewEvidenceStatus(input: {
  review: ReviewedYouTubeCorpusRecord | null | undefined;
  inventoryEntry: PrivateLibraryInventoryEntry | null | undefined;
  suggestionEntry: SuggestionEntry | null | undefined;
  releaseEvidenceEntry: ReleaseEvidenceEntry | null | undefined;
  rebuiltAutomaticReview?: ReviewedYouTubeCorpusRecord | null;
}): CatalogueReviewEvidenceStatus {
  const { review } = input;
  if (!review || review.decision !== "APPROVED") {
    return { current: false, reason: "NOT_APPROVED" };
  }
  if (isAutomaticExactPrivateLibraryReview(review)) {
    const rebuilt = input.rebuiltAutomaticReview;
    return rebuilt?.decision === "APPROVED"
      && JSON.stringify(comparableApprovedReview(rebuilt))
        === JSON.stringify(comparableApprovedReview(review))
      ? { current: true, kind: "AUTOMATIC" }
      : { current: false, reason: "AUTOMATIC_REVIEW_MISMATCH" };
  }
  const binding = review.evidenceBinding;
  if (!binding) return { current: false, reason: "MANUAL_BINDING_MISSING" };
  const inventory = input.inventoryEntry;
  const suggestion = input.suggestionEntry;
  const release = input.releaseEvidenceEntry;
  if (!inventory || !suggestion || !release) {
    return { current: false, reason: "CURRENT_EVIDENCE_MISSING" };
  }
  if (
    suggestion.youtubeVideoId !== review.identity.videoId
    || release.youtubeVideoId !== review.identity.videoId
    || suggestion.sourceSha256 !== inventory.source.sha256
    || release.sourceSha256 !== inventory.source.sha256
    || suggestion.youtubeApprovalFingerprint !== review.identity.approvalFingerprint
    || release.youtubeApprovalFingerprint !== review.identity.approvalFingerprint
  ) {
    return { current: false, reason: "CURRENT_EVIDENCE_NOT_BOUND" };
  }
  const appleCandidate = suggestion.candidates.find(
    (candidate) => candidate.apple.trackId === binding.appleTrackId,
  );
  const musicBrainzMatch = release.matches.find(
    (match) => match.recordingId === binding.musicBrainzRecordingId,
  );
  if (!appleCandidate || !musicBrainzMatch) {
    return { current: false, reason: "SELECTED_EVIDENCE_MISSING" };
  }
  const currentFingerprint = selectedManualCatalogueEvidenceFingerprint({
    sourceSha256: inventory.source.sha256,
    youtubeApprovalFingerprint: review.identity.approvalFingerprint,
    appleCandidate,
    musicBrainzMatch,
  });
  if (currentFingerprint !== binding.selectedEvidenceFingerprint) {
    return { current: false, reason: "SELECTED_EVIDENCE_CHANGED" };
  }
  return reviewedSongMatchesManualSelection({ review, appleCandidate, musicBrainzMatch })
    ? { current: true, kind: "MANUAL" }
    : { current: false, reason: "REVIEWED_METADATA_CHANGED" };
}

export function isCatalogueReviewEvidenceCurrent(
  input: Parameters<typeof catalogueReviewEvidenceStatus>[0],
): boolean {
  return catalogueReviewEvidenceStatus(input).current;
}
