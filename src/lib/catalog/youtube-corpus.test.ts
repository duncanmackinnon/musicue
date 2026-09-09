import { describe, expect, it } from "vitest";

import {
  discoveredYouTubeCorpusCandidateSchema,
  discoveredYouTubeCorpusSnapshotSchema,
  findDuplicateDiscoveredYouTubeCandidates,
  findDuplicateReviewedYouTubeRecords,
  reviewedCandidateMeetsPopularityPolicy,
  reviewedCatalogueApprovalFingerprint,
  reviewedYouTubeCorpusFileSchema,
  reviewedYouTubeCorpusRecordSchema,
  reviewMatchesCandidateIdentity,
  youtubeApprovalFingerprint,
  youtubeReviewInvalidationReason,
  type DiscoveredYouTubeCorpusCandidate,
  type ReviewedYouTubeCorpusRecord,
} from "@/lib/catalog/youtube-corpus";

function candidate(
  overrides: Partial<DiscoveredYouTubeCorpusCandidate> = {},
): DiscoveredYouTubeCorpusCandidate {
  return {
    videoId: "dQw4w9WgXcQ",
    videoTitle: "Rick Astley - Never Gonna Give You Up (Official Music Video)",
    channelId: "UCuAXFkgsw1L7xaCfnd5JJOw",
    channelTitle: "Rick Astley",
    viewCount: "1700123456",
    durationSeconds: 213,
    fetchedAt: "2026-08-09T12:00:00.000Z",
    hydrationMethod: "YOUTUBE_DATA_API_V3",
    sourceRefs: [{
      discoveryMethod: "YOUTUBE_DATA_API_REGIONAL_CHART",
      regionCode: "CA",
      videoCategoryId: "10",
      rank: 1,
    }],
    publishedAt: "2009-10-25T06:57:33.000Z",
    categoryId: "10",
    privacyStatus: "public",
    uploadStatus: "processed",
    embeddable: true,
    ...overrides,
  };
}

function reviewed(
  discovered = candidate(),
  overrides: Partial<ReviewedYouTubeCorpusRecord> = {},
): ReviewedYouTubeCorpusRecord {
  const base = {
    decision: "APPROVED" as const,
    identity: {
      videoId: discovered.videoId,
      videoTitle: discovered.videoTitle,
      channelId: discovered.channelId,
      approvalFingerprint: youtubeApprovalFingerprint(discovered),
    },
    reviewedAt: "2026-08-09T13:00:00.000Z",
    associationConfirmed: true as const,
    song: {
      slug: "never-gonna-give-you-up",
      title: "Never Gonna Give You Up",
      artist: "Rick Astley",
      album: "Whenever You Need Somebody",
      releaseYear: 1987,
      releaseYearEvidenceUrl: "https://example.test/releases/never-gonna-give-you-up",
      titleAliases: [],
      artistAliases: [],
      genres: ["Pop"],
      difficulty: "EASY" as const,
    },
  };
  return { ...base, ...overrides } as ReviewedYouTubeCorpusRecord;
}

describe("discovered YouTube corpus DTOs", () => {
  it("stores only observed YouTube metadata and both supported discovery sources", () => {
    const watchCandidate = candidate({
      hydrationMethod: "YOUTUBE_DATA_API_V3",
      sourceRefs: [{
        discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
        playlistId: "PL-real-public-list",
        rank: 7,
      }],
      publishedAt: undefined,
      categoryId: undefined,
      privacyStatus: undefined,
      uploadStatus: undefined,
      embeddable: undefined,
    });
    const parsed = discoveredYouTubeCorpusCandidateSchema.parse(watchCandidate);

    expect(parsed.videoTitle).toBe(watchCandidate.videoTitle);
    expect(parsed.viewCount).toBe("1700123456");
    expect(parsed).not.toHaveProperty("title");
    expect(parsed).not.toHaveProperty("artist");
    expect(parsed).not.toHaveProperty("releaseYear");
    expect(parsed.sourceRefs[0]).toEqual({
      discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
      playlistId: "PL-real-public-list",
      rank: 7,
    });
  });

  it("rejects fabricated extras, non-decimal counts, and duplicate source references", () => {
    expect(discoveredYouTubeCorpusCandidateSchema.safeParse({
      ...candidate(),
      releaseYear: 1987,
    }).success).toBe(false);
    expect(discoveredYouTubeCorpusCandidateSchema.safeParse(candidate({
      viewCount: "1.7B",
    })).success).toBe(false);
    const source = candidate().sourceRefs[0]!;
    expect(discoveredYouTubeCorpusCandidateSchema.safeParse(candidate({
      sourceRefs: [source, source],
    })).success).toBe(false);
  });

  it("rejects duplicate video IDs in a snapshot and reports their indexes", () => {
    const duplicates = findDuplicateDiscoveredYouTubeCandidates([
      candidate(),
      candidate({ videoTitle: "A changed title" }),
    ]);
    expect(duplicates).toEqual([{
      field: "videoId",
      value: "dQw4w9WgXcQ",
      indexes: [0, 1],
    }]);
    expect(discoveredYouTubeCorpusSnapshotSchema.safeParse({
      schemaVersion: 1,
      provider: "YOUTUBE",
      generatedAt: "2026-08-09T12:00:00.000Z",
      sources: [{
        discoveryMethod: "YOUTUBE_DATA_API_REGIONAL_CHART",
        regionCode: "CA",
        videoCategoryId: "10",
      }],
      candidates: [candidate(), candidate()],
    }).success).toBe(false);
  });
});

describe("reviewed YouTube corpus DTOs", () => {
  it("binds downstream decisions to canonical song metadata as well as video identity", () => {
    const approval = reviewed();
    if (approval.decision !== "APPROVED") throw new Error("Expected approved fixture.");
    const fingerprint = reviewedCatalogueApprovalFingerprint(approval);
    const changedYear = {
      ...approval,
      song: { ...approval.song, releaseYear: approval.song.releaseYear + 1 },
    };
    const changedEvidence = {
      ...approval,
      song: {
        ...approval.song,
        releaseYearEvidenceUrl: `${approval.song.releaseYearEvidenceUrl}/replacement`,
      },
    };

    expect(reviewedCatalogueApprovalFingerprint(approval)).toBe(fingerprint);
    expect(reviewedCatalogueApprovalFingerprint(changedYear)).not.toBe(fingerprint);
    expect(reviewedCatalogueApprovalFingerprint(changedEvidence)).not.toBe(fingerprint);
    expect(youtubeApprovalFingerprint(approval.identity)).toBe(
      youtubeApprovalFingerprint(changedYear.identity),
    );
  });

  it("requires an exact stable approval fingerprint and rejects unknown fields", () => {
    const record = reviewed();
    expect(reviewedYouTubeCorpusRecordSchema.parse(record)).toEqual(record);
    expect(reviewedYouTubeCorpusRecordSchema.safeParse({
      ...record,
      identity: { ...record.identity, approvalFingerprint: "0".repeat(64) },
    }).success).toBe(false);
    expect(reviewedYouTubeCorpusRecordSchema.safeParse({
      ...record,
      generatedViewCount: 123,
    }).success).toBe(false);
  });

  it("invalidates approval on video title or channel identity changes, not view changes", () => {
    const discovered = candidate();
    const review = reviewed(discovered);
    expect(reviewMatchesCandidateIdentity(review, candidate({ viewCount: "1800000000" }))).toBe(true);
    expect(youtubeReviewInvalidationReason(
      review,
      candidate({ videoTitle: "A replacement upload" }),
    )).toBe("VIDEO_TITLE_CHANGED");
    expect(youtubeReviewInvalidationReason(
      review,
      candidate({ channelId: "UC-replacement-channel" }),
    )).toBe("CHANNEL_ID_CHANGED");
  });

  it("detects duplicate videos, slugs, and normalized song identities", () => {
    const first = reviewed();
    const secondCandidate = candidate({
      videoId: "9bZkp7q19f0",
      videoTitle: "Second official video",
      channelId: "UC-second-channel",
    });
    const second = reviewed(secondCandidate, {
      song: {
        ...(first.decision === "APPROVED" ? first.song : {}),
        title: "NEVER GONNA GIVE YOU UP!",
        artist: "Rick Astley",
      } as never,
    });
    const duplicates = findDuplicateReviewedYouTubeRecords([first, second]);
    expect(duplicates.map((duplicate) => duplicate.field)).toEqual([
      "slug",
      "songIdentity",
    ]);
    expect(reviewedYouTubeCorpusFileSchema.safeParse({
      schemaVersion: 1,
      records: [first, second],
    }).success).toBe(false);
  });

  it("applies release-era popularity tiers only to current approved identities", () => {
    const discovered = candidate({ viewCount: "50000000" });
    const approved = reviewed(discovered);
    expect(reviewedCandidateMeetsPopularityPolicy(approved, discovered)).toBe(true);
    expect(reviewedCandidateMeetsPopularityPolicy(
      approved,
      candidate({ viewCount: "49999999" }),
    )).toBe(false);
    expect(reviewedCandidateMeetsPopularityPolicy(
      approved,
      candidate({ videoTitle: "Changed after review", viewCount: "5000000000" }),
    )).toBe(false);
    const rejected = reviewedYouTubeCorpusRecordSchema.parse({
      decision: "REJECTED",
      identity: approved.identity,
      reviewedAt: "2026-08-09T13:00:00.000Z",
      reason: "Not the official song upload.",
    });
    expect(reviewedCandidateMeetsPopularityPolicy(rejected, discovered)).toBe(false);
  });
});
