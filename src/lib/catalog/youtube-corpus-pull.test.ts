import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  parseIso8601DurationSeconds,
  pullYouTubeCorpus,
} from "../../../scripts/lib/youtube-corpus-pull";
import type { YouTubeCorpusVideo } from "@/lib/server/youtube-corpus-api";

const now = new Date("2026-08-09T12:00:00.000Z");
const playlistA = "PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM";
const playlistB = "PL4fGSI1pDJn69On1f-8NAvX_CYlx7QyZc";

function apiVideo(videoId: string): YouTubeCorpusVideo {
  return {
    videoId,
    snippet: {
      publishedAt: "2020-01-21T00:00:00Z",
      channelId: "UC-observed-channel",
      title: `Raw YouTube title ${videoId}`,
      channelTitle: "Observed channel",
      categoryId: "10",
      liveBroadcastContent: "none",
    },
    contentDetails: {
      duration: "PT3M24S",
      licensedContent: true,
      regionRestriction: null,
    },
    statistics: { viewCount: "123456789" },
    status: { privacyStatus: "public", embeddable: true, publicStatsViewable: true },
    fetchedAt: now.toISOString(),
  };
}

describe("YouTube corpus pull", () => {
  it("merges Data API playlist membership and stores only raw API evidence", async () => {
    const apiClient = {
      discoverMostPopularMusicVideos: vi.fn(),
      listPlaylistVideos: vi.fn(async (playlistId: string) => ({
        playlistId,
        entries: playlistId === playlistA
          ? [{ videoId: "4NRXx6U8ABQ", position: 2 }]
          : [
              { videoId: "4NRXx6U8ABQ", position: 3 },
              { videoId: "JGwWNGJdvx8", position: 1 },
            ],
      })),
      hydrateVideos: vi.fn(async (videoIds: readonly string[]) => ({
        unavailableVideoIds: [],
        videos: videoIds.map(apiVideo),
      })),
    };
    const result = await pullYouTubeCorpus({
      playlistSources: [{ playlistId: playlistA }, { playlistId: playlistB }],
      dependencies: {
        clock: () => now,
        apiClient,
      },
    });

    expect(result.snapshot.candidates).toHaveLength(2);
    expect(apiClient.listPlaylistVideos).toHaveBeenCalledTimes(2);
    expect(apiClient.hydrateVideos).toHaveBeenCalledTimes(1);
    const merged = result.snapshot.candidates.find((candidate) => candidate.videoId === "4NRXx6U8ABQ");
    expect(merged).toMatchObject({
      videoTitle: "Raw YouTube title 4NRXx6U8ABQ",
      viewCount: "123456789",
      hydrationMethod: "YOUTUBE_DATA_API_V3",
      sourceRefs: expect.arrayContaining([
        { discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST", playlistId: playlistA, rank: 2 },
        { discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST", playlistId: playlistB, rank: 3 },
      ]),
    });
    expect(merged).not.toHaveProperty("artist");
    expect(merged).not.toHaveProperty("releaseYear");
  });

  it("reuses only fresh identity evidence and refreshes its current ranks", async () => {
    const previous = {
      schemaVersion: 1 as const,
      provider: "YOUTUBE" as const,
      generatedAt: now.toISOString(),
      sources: [{ discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST" as const, playlistId: playlistA }],
      candidates: [{
        videoId: "4NRXx6U8ABQ",
        channelId: "UC-observed-channel",
        channelTitle: "Observed channel",
        viewCount: "123456789",
        fetchedAt: new Date(now.valueOf() - 60_000).toISOString(),
        durationSeconds: 204,
        hydrationMethod: "YOUTUBE_DATA_API_V3" as const,
        videoTitle: "Previously observed",
        publishedAt: "2020-01-21T00:00:00Z",
        categoryId: "10",
        privacyStatus: "public" as const,
        embeddable: true,
        sourceRefs: [{
          discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST" as const,
          playlistId: playlistA,
          rank: 99,
        }],
      }],
    };
    const apiClient = {
      discoverMostPopularMusicVideos: vi.fn(),
      listPlaylistVideos: vi.fn(async () => ({
        playlistId: playlistA,
        entries: [{ videoId: "4NRXx6U8ABQ", position: 4 }],
      })),
      hydrateVideos: vi.fn(),
    };

    const result = await pullYouTubeCorpus({
      playlistSources: [{ playlistId: playlistA }],
      previousSnapshot: previous,
      maxReuseAgeMs: 3_600_000,
      dependencies: {
        clock: () => now,
        apiClient,
      },
    });

    expect(result.reusedCandidateCount).toBe(1);
    expect(apiClient.hydrateVideos).not.toHaveBeenCalled();
    expect(result.snapshot.candidates[0]?.videoTitle).toBe("Previously observed");
    expect(result.snapshot.candidates[0]?.sourceRefs[0]).toMatchObject({ rank: 4 });
  });

  it("uses official Data API hydration without inferring canonical song fields", async () => {
    const apiClient = {
      discoverMostPopularMusicVideos: vi.fn(),
      listPlaylistVideos: vi.fn(async () => ({
        playlistId: playlistA,
        entries: [{ videoId: "4NRXx6U8ABQ", position: 1 }],
      })),
      hydrateVideos: vi.fn(async () => ({
        unavailableVideoIds: [],
        videos: [{
          videoId: "4NRXx6U8ABQ",
          snippet: {
            publishedAt: "2020-01-21T00:00:00Z",
            channelId: "UC-observed",
            title: "The Weeknd - Blinding Lights (Official Video)",
            channelTitle: "TheWeekndVEVO",
            categoryId: "10",
            liveBroadcastContent: "none" as const,
          },
          contentDetails: {
            duration: "PT4M21S",
            licensedContent: true,
            regionRestriction: null,
          },
          statistics: { viewCount: "1000000000" },
          status: { privacyStatus: "public" as const, embeddable: true, publicStatsViewable: true },
          fetchedAt: now.toISOString(),
        }],
      })),
    };
    const result = await pullYouTubeCorpus({
      playlistSources: [{ playlistId: playlistA }],
      dependencies: {
        clock: () => now,
        apiClient,
      },
    });
    expect(result.snapshot.candidates[0]).toMatchObject({
      durationSeconds: 261,
      categoryId: "10",
      privacyStatus: "public",
      hydrationMethod: "YOUTUBE_DATA_API_V3",
    });
    expect(result.snapshot.candidates[0]).not.toHaveProperty("songTitle");
  });

  it("checkpoints successful candidates and omits unavailable videos without inventing rows", async () => {
    const progress = vi.fn();
    const apiClient = {
      discoverMostPopularMusicVideos: vi.fn(),
      listPlaylistVideos: vi.fn(async () => ({
        playlistId: playlistA,
        entries: [
          { videoId: "4NRXx6U8ABQ", position: 1 },
          { videoId: "JGwWNGJdvx8", position: 2 },
        ],
      })),
      hydrateVideos: vi.fn(async () => ({
        videos: [apiVideo("4NRXx6U8ABQ")],
        unavailableVideoIds: ["JGwWNGJdvx8"],
      })),
    };
    const result = await pullYouTubeCorpus({
      playlistSources: [{ playlistId: playlistA }],
      onProgress: progress,
      dependencies: {
        clock: () => now,
        apiClient,
      },
    });
    expect(result.snapshot.candidates.map((candidate) => candidate.videoId)).toEqual(["4NRXx6U8ABQ"]);
    expect(result.unavailableVideoIds).toEqual(["JGwWNGJdvx8"]);
    expect(progress).toHaveBeenCalled();
  });
});

describe("YouTube ISO duration parsing", () => {
  it.each([
    ["PT3M30S", 210],
    ["PT1H2M3S", 3_723],
    ["P1DT2S", 86_402],
  ])("parses %s", (value, expected) => {
    expect(parseIso8601DurationSeconds(value)).toBe(expected);
  });

  it("rejects malformed durations", () => {
    expect(() => parseIso8601DurationSeconds("3:30")).toThrow(/Unsupported/u);
  });
});
