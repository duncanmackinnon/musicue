import { describe, expect, it } from "vitest";

import {
  YOUTUBE_CORPUS_RETENTION_MS,
  youtubeCorpusPersistenceRecord,
} from "../../../scripts/lib/youtube-corpus-import";

describe("YouTube corpus persistence", () => {
  it("preserves exact observed evidence and computes a 30-day refresh deadline", () => {
    const fetchedAt = "2026-08-09T12:00:00.000Z";
    const record = youtubeCorpusPersistenceRecord({
      videoId: "4NRXx6U8ABQ",
      videoTitle: "The Weeknd - Blinding Lights (Official Video)",
      channelId: "UCF_fDSgPpBQuh1MsUTgIARQ",
      channelTitle: "TheWeekndVEVO",
      viewCount: "1051973820",
      durationSeconds: 263,
      fetchedAt,
      hydrationMethod: "YOUTUBE_DATA_API_V3",
      sourceRefs: [{
        discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
        playlistId: "PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM",
        rank: 1,
      }],
    });

    expect(record.viewCount).toBe(BigInt("1051973820"));
    expect(record.videoTitle).toBe("The Weeknd - Blinding Lights (Official Video)");
    expect(record.expiresAt.valueOf() - record.fetchedAt.valueOf()).toBe(
      YOUTUBE_CORPUS_RETENTION_MS,
    );
    expect(record.approvalFingerprint).toMatch(/^[a-f\d]{64}$/u);
    expect(record).not.toHaveProperty("songTitle");
    expect(record).not.toHaveProperty("releaseYear");
  });

  it("keeps optional YouTube upload time separate from a song release year", () => {
    const record = youtubeCorpusPersistenceRecord({
      videoId: "JGwWNGJdvx8",
      videoTitle: "Observed title",
      channelId: "UC-channel",
      channelTitle: "Observed channel",
      viewCount: "1",
      durationSeconds: 200,
      fetchedAt: "2026-08-09T12:00:00.000Z",
      hydrationMethod: "YOUTUBE_DATA_API_V3",
      sourceRefs: [{
        discoveryMethod: "YOUTUBE_DATA_API_REGIONAL_CHART",
        regionCode: "CA",
        videoCategoryId: "10",
        rank: 1,
      }],
      publishedAt: "2017-01-30T00:00:00.000Z",
      categoryId: "10",
      privacyStatus: "public",
      embeddable: true,
    });
    expect(record.publishedAt?.toISOString()).toBe("2017-01-30T00:00:00.000Z");
    expect(record).not.toHaveProperty("releaseYear");
  });
});
