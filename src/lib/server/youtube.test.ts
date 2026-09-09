import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  fetchYouTubeVideoStatistics,
  YouTubeMetadataError,
} from "@/lib/server/youtube";

describe("fetchYouTubeVideoStatistics", () => {
  it("allowlists and converts an official video's view count", async () => {
    const fetchedAt = new Date("2026-08-05T12:00:00.000Z");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [{
        id: "dQw4w9WgXcQ",
        snippet: { title: "Never Gonna Give You Up", channelTitle: "RickAstleyVEVO", ignored: "private-noise" },
        statistics: { viewCount: "1700123456", ignored: "private-noise" },
      }],
      ignored: "private-noise",
    }), { status: 200 }));

    await expect(fetchYouTubeVideoStatistics("dQw4w9WgXcQ", {
      apiKey: "test-key",
      fetcher,
      now: fetchedAt,
    })).resolves.toEqual({
      videoId: "dQw4w9WgXcQ",
      videoTitle: "Never Gonna Give You Up",
      channelTitle: "RickAstleyVEVO",
      viewCount: BigInt("1700123456"),
      fetchedAt,
    });

    const requested = fetcher.mock.calls[0]?.[0];
    expect(String(requested)).toContain("part=snippet%2Cstatistics");
    expect(String(requested)).toContain("id=dQw4w9WgXcQ");
    expect(new URL(String(requested)).searchParams.has("key")).toBe(false);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-goog-api-key"))
      .toBe("test-key");
  });

  it("fails closed when the API key is missing", async () => {
    await expect(fetchYouTubeVideoStatistics("dQw4w9WgXcQ", { apiKey: "" }))
      .rejects.toMatchObject({ code: "NOT_CONFIGURED" } satisfies Partial<YouTubeMetadataError>);
  });

  it("rejects unavailable and malformed videos", async () => {
    const noItems = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
    await expect(fetchYouTubeVideoStatistics("dQw4w9WgXcQ", { apiKey: "x", fetcher: noItems }))
      .rejects.toMatchObject({ code: "VIDEO_NOT_FOUND" } satisfies Partial<YouTubeMetadataError>);

    await expect(fetchYouTubeVideoStatistics("too-short", { apiKey: "x" }))
      .rejects.toMatchObject({ code: "VIDEO_NOT_FOUND" } satisfies Partial<YouTubeMetadataError>);
  });

  it("turns network failures into a safe upstream error", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket details must stay private"));
    await expect(fetchYouTubeVideoStatistics("testVideo01", { apiKey: "x", fetcher }))
      .rejects.toMatchObject({ code: "UPSTREAM_ERROR" } satisfies Partial<YouTubeMetadataError>);
  });

  it("explains an invalid Google credential without exposing it", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: {
        code: 400,
        message: "API key not valid. Please pass a valid API key.",
        status: "INVALID_ARGUMENT",
        errors: [{ reason: "badRequest" }],
      },
    }), { status: 400 }));

    await expect(fetchYouTubeVideoStatistics("testVideo01", {
      apiKey: "not-a-real-secret",
      fetcher,
    })).rejects.toMatchObject({
      code: "INVALID_CREDENTIAL",
      message: expect.stringMatching(/begins with AIza.*OAuth client ID/iu),
    } satisfies Partial<YouTubeMetadataError>);
  });
});
