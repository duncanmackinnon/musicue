import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  parseYouTubeVerifyArguments,
  verifyYouTubeApi,
  YOUTUBE_VERIFY_VIDEO_ID,
} from "../../../scripts/verify-youtube-api";

describe("YouTube API verification CLI", () => {
  it("prints safe public metadata without printing or URL-encoding the key", async () => {
    const apiKey = "test-secret-youtube-key";
    const write = vi.fn<(message: string) => void>();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [{
        id: YOUTUBE_VERIFY_VIDEO_ID,
        snippet: {
          title: "YouTube Developers Live: Embedded Web Player Customization",
          channelTitle: "Google for Developers",
        },
        statistics: { viewCount: "123456" },
      }],
    })));

    await verifyYouTubeApi({
      apiKey,
      fetcher,
      now: new Date("2026-08-09T12:00:00.000Z"),
      write,
    });

    const output = write.mock.calls.flatMap(([message]) => message).join("");
    expect(output).toContain("YouTube Data API v3 verification succeeded");
    expect(output).toContain(YOUTUBE_VERIFY_VIDEO_ID);
    expect(output).toContain("123,456");
    expect(output).not.toContain(apiKey);

    const requestedUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(requestedUrl.searchParams.has("key")).toBe(false);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-goog-api-key"))
      .toBe(apiKey);
  });

  it("fails before fetching when the key is absent", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(verifyYouTubeApi({ apiKey: "", fetcher }))
      .rejects.toThrow(/YOUTUBE_API_KEY/u);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("parses and validates an optional video ID", () => {
    expect(parseYouTubeVerifyArguments([])).toEqual({
      help: false,
      videoId: YOUTUBE_VERIFY_VIDEO_ID,
    });
    expect(parseYouTubeVerifyArguments(["--video-id", "dQw4w9WgXcQ"]))
      .toEqual({ help: false, videoId: "dQw4w9WgXcQ" });
    expect(() => parseYouTubeVerifyArguments(["--video-id", "bad"]))
      .toThrow(/11-character/u);
    expect(() => parseYouTubeVerifyArguments(["--unknown"]))
      .toThrow(/Unknown/u);
  });
});
