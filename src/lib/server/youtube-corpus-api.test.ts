import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createYouTubeCorpusApiClient,
  YouTubeCorpusApiError,
} from "@/lib/server/youtube-corpus-api";

function videoResource(
  id: string,
  overrides: {
    viewCount?: string;
    title?: string;
    regionRestriction?: { allowed?: string[]; blocked?: string[] };
  } = {},
) {
  return {
    id,
    snippet: {
      publishedAt: "2009-10-25T06:57:33Z",
      channelId: "UCuAXFkgsw1L7xaCfnd5JJOw",
      title: overrides.title ?? "Raw YouTube video title",
      channelTitle: "Raw YouTube channel title",
      categoryId: "10",
      liveBroadcastContent: "none",
    },
    contentDetails: {
      duration: "PT3M33S",
      licensedContent: true,
      ...(overrides.regionRestriction
        ? { regionRestriction: overrides.regionRestriction }
        : {}),
    },
    statistics: {
      viewCount: overrides.viewCount ?? "123456789",
    },
    status: {
      privacyStatus: "public",
      embeddable: true,
      publicStatsViewable: true,
    },
  };
}

function videoId(index: number): string {
  return `vid${index.toString().padStart(8, "0")}`;
}

describe("YouTubeCorpusApiClient", () => {
  it("discovers category-10 most-popular videos and returns only raw allowlisted fields", async () => {
    const fetchedAt = new Date("2026-08-09T12:34:56.000Z");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [videoResource("dQw4w9WgXcQ", {
        viewCount: "900719925474099312345",
        title: "Uploader supplied title",
        regionRestriction: { blocked: ["DE"] },
      })],
    })));
    const client = createYouTubeCorpusApiClient({
      apiKey: "test-api-key",
      fetcher,
      clock: () => fetchedAt,
    });

    const result = await client.discoverMostPopularMusicVideos("CA");

    expect(result).toEqual({
      regionCode: "CA",
      videos: [{
        videoId: "dQw4w9WgXcQ",
        snippet: {
          publishedAt: "2009-10-25T06:57:33Z",
          channelId: "UCuAXFkgsw1L7xaCfnd5JJOw",
          title: "Uploader supplied title",
          channelTitle: "Raw YouTube channel title",
          categoryId: "10",
          liveBroadcastContent: "none",
        },
        contentDetails: {
          duration: "PT3M33S",
          licensedContent: true,
          regionRestriction: { allowed: null, blocked: ["DE"] },
        },
        statistics: { viewCount: "900719925474099312345" },
        status: {
          privacyStatus: "public",
          embeddable: true,
          publicStatsViewable: true,
        },
        fetchedAt: fetchedAt.toISOString(),
      }],
    });
    expect(Object.keys(result.videos[0] ?? {})).not.toEqual(expect.arrayContaining([
      "artist",
      "songTitle",
      "releaseYear",
      "official",
    ]));

    const requested = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(requested.origin + requested.pathname).toBe("https://www.googleapis.com/youtube/v3/videos");
    expect(requested.searchParams.get("chart")).toBe("mostPopular");
    expect(requested.searchParams.get("videoCategoryId")).toBe("10");
    expect(requested.searchParams.get("regionCode")).toBe("CA");
    expect(requested.searchParams.get("maxResults")).toBe("50");
    expect(requested.searchParams.get("part")).toBe("snippet,contentDetails,statistics,status");
    expect(requested.searchParams.get("fields")).toContain("statistics(viewCount)");
    expect(requested.searchParams.get("fields")).not.toContain("description");
    expect(requested.searchParams.has("key")).toBe(false);
    const requestHeaders = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get("x-goog-api-key")).toBe("test-api-key");
  });

  it("lists every playlist page through the Data API and returns one-based ranks", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const pageToken = new URL(String(input)).searchParams.get("pageToken");
      return new Response(JSON.stringify(pageToken
        ? {
            items: [{
              contentDetails: { videoId: "JGwWNGJdvx8" },
              snippet: { position: 1 },
            }, {
              contentDetails: { videoId: "4NRXx6U8ABQ" },
              snippet: { position: 4 },
            }],
          }
        : {
            nextPageToken: "next-page",
            items: [{
              contentDetails: { videoId: "4NRXx6U8ABQ" },
              snippet: { position: 0 },
            }],
          }));
    });
    const client = createYouTubeCorpusApiClient({ apiKey: "playlist-key", fetcher });

    await expect(client.listPlaylistVideos("PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM"))
      .resolves.toEqual({
        playlistId: "PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM",
        entries: [
          { videoId: "4NRXx6U8ABQ", position: 1 },
          { videoId: "JGwWNGJdvx8", position: 2 },
        ],
      });

    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    const secondUrl = new URL(String(fetcher.mock.calls[1]?.[0]));
    expect(firstUrl.pathname).toBe("/youtube/v3/playlistItems");
    expect(firstUrl.searchParams.get("part")).toBe("contentDetails,snippet");
    expect(firstUrl.searchParams.get("maxResults")).toBe("50");
    expect(firstUrl.searchParams.has("key")).toBe(false);
    expect(secondUrl.searchParams.get("pageToken")).toBe("next-page");
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-goog-api-key"))
      .toBe("playlist-key");
  });

  it("hydrates in deduplicated chunks of at most 50 and preserves request order", async () => {
    const requestedIds = Array.from({ length: 121 }, (_, index) => videoId(index));
    const unavailableId = requestedIds[65] as string;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const ids = new URL(String(input)).searchParams.get("id")?.split(",") ?? [];
      const items = ids
        .filter((id) => id !== unavailableId)
        .reverse()
        .map((id) => videoResource(id));
      return new Response(JSON.stringify({ items }));
    });
    const client = createYouTubeCorpusApiClient({
      apiKey: "test-api-key",
      fetcher,
      clock: () => new Date("2026-08-09T00:00:00.000Z"),
    });

    const result = await client.hydrateVideos([
      ...requestedIds,
      requestedIds[0] as string,
    ]);

    expect(fetcher).toHaveBeenCalledTimes(3);
    const chunkSizes = fetcher.mock.calls.map(([input]) =>
      new URL(String(input)).searchParams.get("id")?.split(",").length);
    expect(chunkSizes).toEqual([50, 50, 21]);
    expect(result.videos.map((video) => video.videoId)).toEqual(
      requestedIds.filter((id) => id !== unavailableId),
    );
    expect(result.unavailableVideoIds).toEqual([unavailableId]);
  });

  it("fails closed on fields outside the strict response allowlist", async () => {
    const resource = {
      ...videoResource("dQw4w9WgXcQ"),
      description: "must not enter the corpus response",
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [resource],
    })));
    const client = createYouTubeCorpusApiClient({ apiKey: "test-api-key", fetcher });

    await expect(client.discoverMostPopularMusicVideos("US"))
      .rejects.toMatchObject({
        code: "INVALID_RESPONSE",
        operation: "DISCOVER",
        retryable: false,
      } satisfies Partial<YouTubeCorpusApiError>);
  });

  it("rejects malformed counts and unexpected hydration IDs", async () => {
    const invalidCountFetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [videoResource("dQw4w9WgXcQ", { viewCount: "12.3M" })],
    })));
    await expect(createYouTubeCorpusApiClient({
      apiKey: "test-api-key",
      fetcher: invalidCountFetcher,
    }).discoverMostPopularMusicVideos("US"))
      .rejects.toMatchObject({ code: "INVALID_RESPONSE" } satisfies Partial<YouTubeCorpusApiError>);

    const wrongIdFetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [videoResource("dQw4w9WgXcQ")],
    })));
    await expect(createYouTubeCorpusApiClient({
      apiKey: "test-api-key",
      fetcher: wrongIdFetcher,
    }).hydrateVideos(["testVideo01"]))
      .rejects.toMatchObject({
        code: "INVALID_RESPONSE",
        operation: "HYDRATE",
      } satisfies Partial<YouTubeCorpusApiError>);
  });

  it("validates configuration and caller-controlled identifiers before fetching", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const unconfigured = createYouTubeCorpusApiClient({ apiKey: "", fetcher });
    await expect(unconfigured.discoverMostPopularMusicVideos("US"))
      .rejects.toMatchObject({ code: "NOT_CONFIGURED" } satisfies Partial<YouTubeCorpusApiError>);

    const configured = createYouTubeCorpusApiClient({ apiKey: "test-api-key", fetcher });
    await expect(configured.discoverMostPopularMusicVideos("usa"))
      .rejects.toMatchObject({ code: "INVALID_ARGUMENT" } satisfies Partial<YouTubeCorpusApiError>);
    await expect(configured.listPlaylistVideos("bad"))
      .rejects.toMatchObject({ code: "INVALID_ARGUMENT" } satisfies Partial<YouTubeCorpusApiError>);
    await expect(configured.hydrateVideos(["too-short"]))
      .rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
        operation: "HYDRATE",
      } satisfies Partial<YouTubeCorpusApiError>);
    await expect(configured.hydrateVideos([])).resolves.toEqual({
      videos: [],
      unavailableVideoIds: [],
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "ACCESS_DENIED", false],
    [429, "RATE_LIMITED", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i to a typed %s error", async (status, code, retryable) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    const client = createYouTubeCorpusApiClient({ apiKey: "test-api-key", fetcher });

    await expect(client.discoverMostPopularMusicVideos("US"))
      .rejects.toMatchObject({
        code,
        operation: "DISCOVER",
        retryable,
        status,
      } satisfies Partial<YouTubeCorpusApiError>);
  });

  it("maps network failures without leaking their details", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(
      new Error("secret socket and credential details"),
    );
    const client = createYouTubeCorpusApiClient({ apiKey: "test-api-key", fetcher });

    const error = await client.discoverMostPopularMusicVideos("US").catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
    } satisfies Partial<YouTubeCorpusApiError>);
    expect((error as Error).message).not.toContain("secret socket");
  });
});
