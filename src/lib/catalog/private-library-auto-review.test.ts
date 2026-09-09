import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { buildExactPrivateLibraryReviews } from "@/lib/catalog/private-library-auto-review";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";

const inventorySha256 = "a".repeat(64);
const evidenceSha256 = "b".repeat(64);
const suggestionsSha256 = "e".repeat(64);
const videoId = "dQw4w9WgXcQ";
const sourceSha256 = "c".repeat(64);
const youtube = {
  videoId,
  videoTitle: "Example Artist - Example Song (Official Video)",
  channelTitle: "Example Artist",
  channelId: "channel-1",
  viewCount: "123456789",
  publishedAt: "2020-01-01T00:00:00.000Z",
  duration: "PT3M30S",
  fetchedAt: "2026-08-11T00:00:00.000Z",
  publicAvailability: {
    privacyStatus: "public" as const,
    embeddable: true,
    publicStatsViewable: true,
  },
};
const fingerprint = youtubeApprovalFingerprint({
  videoId,
  videoTitle: youtube.videoTitle,
  channelId: youtube.channelId,
});

const evidence = {
  schemaVersion: 1 as const,
  evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA" as const,
  provider: "YOUTUBE_DATA_API_V3" as const,
  generatedAt: "2026-08-11T00:00:00.000Z",
  inventorySha256,
  sourceRoot: "var/source-audio/private",
  entries: [{
    youtubeVideoId: videoId,
    source: {
      relativePath: `Example Artist - Example Song [${videoId}].mp3`,
      sha256: sourceSha256,
      bytes: 100,
      extension: ".mp3" as const,
      durationSeconds: 210,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 73.5,
    },
    youtube,
  }],
  missingVideoIds: [],
};

const candidate = {
  apple: {
    trackId: 123,
    trackName: "Example Song",
    artistName: "Example Artist",
    collectionName: "Example Album",
    releaseDate: "2019-03-01T00:00:00.000Z",
    primaryGenreName: "Pop",
    trackViewUrl: "https://music.apple.com/us/song/example/123",
    trackTimeMillis: 210_000,
  },
  evidenceUrl: "https://music.apple.com/us/song/example/123",
  suggestedReleaseYear: 2019,
  releaseYearEvidence: {
    kind: "APPLE_CATALOG_RELEASE_DATE" as const,
    releaseDate: "2019-03-01T00:00:00.000Z",
    warning: "CATALOG_DATE_REQUIRES_REVIEW" as const,
  },
  confidence: "HIGH" as const,
  score: 100,
  reasons: [
    "TITLE_EXACT_IN_SOURCE_FILENAME" as const,
    "ARTIST_EXACT_IN_SOURCE_FILENAME" as const,
    "TITLE_EXACT_IN_YOUTUBE_TITLE" as const,
    "ARTIST_EXACT_IN_YOUTUBE_TITLE" as const,
  ],
  exactAgreement: {
    sourceFilename: { title: true, artist: true },
    youtubeVideoTitle: { title: true, artist: true },
  },
  discoveredBy: ["SOURCE_FILENAME" as const, "YOUTUBE_VIDEO_TITLE" as const],
  reviewRequired: true as const,
};

const suggestions = {
  schemaVersion: 1 as const,
  evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS" as const,
  provider: "APPLE_ITUNES_SEARCH_API" as const,
  inventorySha256,
  youtubeEvidenceSha256: evidenceSha256,
  country: "US",
  queryLimit: 25,
  entries: [{
    youtubeVideoId: videoId,
    sourceSha256,
    youtubeApprovalFingerprint: fingerprint,
    youtubeEvidenceStatus: "BOUND" as const,
    status: "SUGGESTIONS_READY" as const,
    queries: [{
      term: "Example Artist - Example Song",
      origins: ["SOURCE_FILENAME" as const],
      cacheKey: "d".repeat(64),
      fetchedAt: "2026-08-11T00:00:00.000Z",
    }],
    candidates: [candidate],
  }],
  summary: {
    files: 1,
    searched: 1,
    pendingYouTubeEvidence: 0,
    withSuggestions: 1,
    highConfidenceCandidates: 1,
  },
};

const musicBrainzEvidence = {
  schemaVersion: 1 as const,
  evidenceType: "PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE" as const,
  provider: "MUSICBRAINZ_WS_2" as const,
  generatedAt: "2026-08-11T00:00:00.000Z",
  inventorySha256,
  youtubeEvidenceSha256: evidenceSha256,
  identitySuggestionsSha256: suggestionsSha256,
  queryLimit: 25,
  entries: [{
    youtubeVideoId: videoId,
    sourceSha256,
    youtubeApprovalFingerprint: fingerprint,
    status: "MATCHED" as const,
    appleIdentity: {
      trackId: candidate.apple.trackId,
      title: candidate.apple.trackName,
      artist: candidate.apple.artistName,
    },
    query: {
      cacheKey: "f".repeat(64),
      title: candidate.apple.trackName,
      artist: candidate.apple.artistName,
      fetchedAt: "2026-08-11T00:00:00.000Z",
    },
    matches: [{
      recordingId: "12345678-1234-4123-8123-123456789abc",
      title: candidate.apple.trackName,
      artistCredit: candidate.apple.artistName,
      score: 100,
      firstReleaseDate: "2019-03-01",
      firstReleaseYear: 2019,
      releaseGroupIds: ["87654321-4321-4321-8321-cba987654321"],
      evidenceUrl: "https://musicbrainz.org/recording/12345678-1234-4123-8123-123456789abc",
      reasons: [
        "TITLE_NORMALIZED_EXACT" as const,
        "ARTIST_NORMALIZED_EXACT" as const,
        "FIRST_RELEASE_DATE_PRESENT" as const,
        "RELEASE_GROUP_PRESENT" as const,
      ],
    }],
    selectedRecordingId: "12345678-1234-4123-8123-123456789abc",
    selectionReasons: ["ONLY_COMPLETE_EXACT_MATCH" as const],
    releaseYearChecks: {
      selectedFirstReleaseYear: 2019,
      appleCatalogueYear: 2019,
      selectedVideoUploadYear: 2020,
      passes: true,
    },
  }],
  summary: {
    files: 1,
    matched: 1,
    ambiguous: 0,
    incomplete: 0,
    unresolved: 0,
  },
};

describe("exact private-library review", () => {
  it("approves an exact cross-provider identity with explicit evidence", () => {
    const result = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence,
      now: new Date("2026-08-11T12:00:00.000Z"),
    });
    expect(result.approved).toBe(1);
    expect(result.unresolved).toEqual([]);
    expect(result.reviewed.records[0]).toMatchObject({
      decision: "APPROVED",
      identity: { videoId, approvalFingerprint: fingerprint },
      song: {
        title: "Example Song",
        artist: "Example Artist",
        releaseYear: 2019,
        releaseYearEvidenceUrl:
          "https://musicbrainz.org/recording/12345678-1234-4123-8123-123456789abc",
        genres: ["Pop"],
      },
    });
  });

  it("keeps fuzzy or pending identities out of the reviewed file", () => {
    const fuzzy = {
      ...suggestions,
      entries: [{
        ...suggestions.entries[0]!,
        candidates: [{ ...candidate, confidence: "MEDIUM" as const }],
      }],
    };
    const result = buildExactPrivateLibraryReviews({
      suggestions: fuzzy,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence,
    });
    expect(result.approved).toBe(0);
    expect(result.reviewed.records).toEqual([]);
    expect(result.unresolved).toEqual([{ youtubeVideoId: videoId, reason: "NO_EXACT_MATCH" }]);
  });

  it("recomputes exact filename and YouTube agreement instead of trusting stored flags", () => {
    const tamperedEvidence = {
      ...evidence,
      entries: [{
        ...evidence.entries[0]!,
        source: {
          ...evidence.entries[0]!.source,
          relativePath: `Unrelated Performer - Unrelated Work [${videoId}].mp3`,
        },
      }],
    };
    const result = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: tamperedEvidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence,
    });

    expect(result.approved).toBe(0);
    expect(result.reviewed.records).toEqual([]);
    expect(result.unresolved).toEqual([{ youtubeVideoId: videoId, reason: "NO_EXACT_MATCH" }]);
  });

  it("uses the selected earliest complete recording while preserving later exact matches", () => {
    const withLaterAlternative = {
      ...musicBrainzEvidence,
      entries: [{
        ...musicBrainzEvidence.entries[0]!,
        matches: [
          musicBrainzEvidence.entries[0]!.matches[0]!,
          {
            ...musicBrainzEvidence.entries[0]!.matches[0]!,
            recordingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            evidenceUrl: "https://musicbrainz.org/recording/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            firstReleaseDate: "2020-01-01",
            firstReleaseYear: 2020,
          },
        ],
        selectionReasons: ["EARLIEST_COMPLETE_FIRST_RELEASE_DATE" as const],
      }],
    };
    const result = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence: withLaterAlternative,
    });
    expect(result.approved).toBe(1);
    expect(result.unresolved).toEqual([]);
    expect(result.reviewed.records[0]?.decision === "APPROVED"
      ? result.reviewed.records[0].song.releaseYear
      : null).toBe(2019);
  });

  it("rejects an earlier MusicBrainz recording year that Apple does not corroborate", () => {
    const disagreement = {
      ...musicBrainzEvidence,
      entries: [{
        ...musicBrainzEvidence.entries[0]!,
        status: "RELEASE_DATE_CONFLICT" as const,
        matches: [{
          ...musicBrainzEvidence.entries[0]!.matches[0]!,
          firstReleaseDate: "1987-03-01",
          firstReleaseYear: 1987,
        }],
        releaseYearChecks: {
          selectedFirstReleaseYear: 1987,
          appleCatalogueYear: 2019,
          selectedVideoUploadYear: 2020,
          passes: false,
        },
      }],
      summary: { files: 1, matched: 0, ambiguous: 0, incomplete: 0, unresolved: 1 },
    };

    const result = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence: disagreement,
    });

    expect(result.approved).toBe(0);
    expect(result.reviewed.records).toEqual([]);
    expect(result.unresolved).toEqual([{
      youtubeVideoId: videoId,
      reason: "MUSICBRAINZ_RELEASE_DATE_CONFLICT",
    }]);
  });

  it.each([
    "MusiCue deterministic exact-match importer v1",
    "MusiCue deterministic MusicBrainz exact-match importer v2",
  ])("revalidates and removes obsolete automatic approval from %s", (reviewedBy) => {
    const approved = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence,
    }).reviewed.records[0]!;
    const legacy = {
      schemaVersion: 1 as const,
      records: [{
        ...approved,
        reviewedBy,
      }],
    };
    const withoutDate = {
      ...musicBrainzEvidence,
      entries: [{
        ...musicBrainzEvidence.entries[0]!,
        status: "EXACT_MATCH_MISSING_RELEASE_DATE" as const,
        matches: [{
          ...musicBrainzEvidence.entries[0]!.matches[0]!,
          firstReleaseDate: null,
          firstReleaseYear: null,
          reasons: [
            "TITLE_NORMALIZED_EXACT" as const,
            "ARTIST_NORMALIZED_EXACT" as const,
            "FIRST_RELEASE_DATE_MISSING_OR_INVALID" as const,
            "RELEASE_GROUP_PRESENT" as const,
          ],
        }],
        selectedRecordingId: null,
        selectionReasons: [],
        releaseYearChecks: null,
      }],
      summary: { files: 1, matched: 0, ambiguous: 0, incomplete: 1, unresolved: 1 },
    };
    const result = buildExactPrivateLibraryReviews({
      suggestions,
      identitySuggestionsSha256: suggestionsSha256,
      youtubeEvidence: evidence,
      youtubeEvidenceSha256: evidenceSha256,
      musicBrainzEvidence: withoutDate,
      existing: legacy,
    });
    expect(result.reviewed.records).toEqual([]);
    expect(result.preserved).toBe(0);
    expect(result.unresolved[0]?.reason).toBe("MUSICBRAINZ_RELEASE_DATE_MISSING");
  });
});
