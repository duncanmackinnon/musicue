import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { PrivateLibraryInventory } from "@/lib/catalog/private-library-inventory";
import {
  hydratePrivateLibraryYouTubeEvidence,
  PrivateLibraryYouTubeEvidenceError,
} from "@/lib/server/private-library-youtube-evidence";

const validApiKey = `AIza${"a".repeat(35)}`;
const inventorySha256 = "f".repeat(64);

function videoId(index: number): string {
  return `v${index.toString().padStart(10, "0")}`;
}

function inventory(count: number): PrivateLibraryInventory {
  return {
    schemaVersion: 1,
    sourceRoot: "var/source-audio/private",
    entries: Array.from({ length: count }, (_, index) => ({
      youtubeVideoId: videoId(index),
      source: {
        relativePath: `Track ${index} [${videoId(index)}].mp3`,
        sha256: index.toString(16).padStart(64, "0"),
        bytes: 1_000 + index,
        extension: ".mp3",
        durationSeconds: 180 + index,
        sampleRateHz: 48_000,
        channels: 2,
        excerptStartSeconds: 30,
      },
      status: "AWAITING_METADATA",
    })),
  };
}

function videoResource(id: string, privacyStatus: "private" | "public" | "unlisted" = "public") {
  return {
    id,
    snippet: {
      publishedAt: "2020-01-02T03:04:05Z",
      channelId: `channel-${id}`,
      title: `Uploader title ${id}`,
      channelTitle: `Uploader channel ${id}`,
      categoryId: "10",
      liveBroadcastContent: "none",
    },
    contentDetails: {
      duration: "PT3M25S",
      licensedContent: true,
    },
    statistics: {
      viewCount: "900719925474099312345",
    },
    status: {
      privacyStatus,
      embeddable: false,
      publicStatsViewable: true,
    },
  };
}

describe("private-library YouTube evidence", () => {
  it("hydrates exact inventory IDs in batches of at most 50 and keeps only raw evidence", async () => {
    const input = inventory(107);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (request) => {
      const ids = new URL(String(request)).searchParams.get("id")?.split(",") ?? [];
      return new Response(JSON.stringify({
        items: ids.toReversed().map((id) => videoResource(id)),
      }));
    });

    const result = await hydratePrivateLibraryYouTubeEvidence(input, {
      apiKey: validApiKey,
      inventorySha256,
      fetcher,
      clock: () => new Date("2026-08-11T13:00:00.000Z"),
    });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.map(([request]) =>
      new URL(String(request)).searchParams.get("id")?.split(",").length))
      .toEqual([50, 50, 7]);
    for (const [request, init] of fetcher.mock.calls) {
      const url = new URL(String(request));
      expect(url.pathname).toBe("/youtube/v3/videos");
      expect(url.searchParams.get("part")).toBe("snippet,contentDetails,statistics,status");
      expect(url.searchParams.get("fields")).toContain("status(privacyStatus,embeddable,publicStatsViewable)");
      expect(url.searchParams.has("key")).toBe(false);
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe(validApiKey);
    }

    expect(result.entries).toHaveLength(107);
    expect(result.inventorySha256).toBe(inventorySha256);
    expect(result.entries.map((entry) => entry.youtube?.videoId))
      .toEqual(input.entries.map((entry) => entry.youtubeVideoId));
    expect(result.entries[0]?.youtube).toEqual({
      videoId: videoId(0),
      videoTitle: `Uploader title ${videoId(0)}`,
      channelTitle: `Uploader channel ${videoId(0)}`,
      channelId: `channel-${videoId(0)}`,
      viewCount: "900719925474099312345",
      publishedAt: "2020-01-02T03:04:05Z",
      duration: "PT3M25S",
      fetchedAt: "2026-08-11T13:00:00.000Z",
      publicAvailability: {
        privacyStatus: "public",
        embeddable: false,
        publicStatsViewable: true,
      },
    });
    expect(Object.keys(result.entries[0]?.youtube ?? {})).not.toEqual(
      expect.arrayContaining(["artist", "canonicalTitle", "releaseYear", "official"]),
    );
    expect(result.missingVideoIds).toEqual([]);
  });

  it("records IDs omitted by the Data API as explicitly missing", async () => {
    const input = inventory(3);
    const missingId = videoId(1);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (request) => {
      const ids = new URL(String(request)).searchParams.get("id")?.split(",") ?? [];
      return new Response(JSON.stringify({
        items: ids.filter((id) => id !== missingId).map((id) => videoResource(id)),
      }));
    });

    const result = await hydratePrivateLibraryYouTubeEvidence(input, {
      apiKey: validApiKey,
      inventorySha256,
      fetcher,
    });

    expect(result.entries[1]).toMatchObject({
      youtubeVideoId: missingId,
      youtube: null,
    });
    expect(result.missingVideoIds).toEqual([missingId]);
  });

  it("rejects non-API credentials before fetching with actionable AIza guidance", async () => {
    const oauthClientId = "123456789.apps.googleusercontent.com";
    const fetcher = vi.fn<typeof fetch>();

    const error = await hydratePrivateLibraryYouTubeEvidence(inventory(1), {
      apiKey: oauthClientId,
      inventorySha256,
      fetcher,
    }).catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      code: "INVALID_API_KEY_FORMAT",
    } satisfies Partial<PrivateLibraryYouTubeEvidenceError>);
    expect((error as Error).message).toContain("begins with AIza");
    expect((error as Error).message).toContain("do not paste an OAuth client ID");
    expect((error as Error).message).not.toContain(oauthClientId);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("turns API authentication failures into safe credential instructions", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { message: `rejected ${validApiKey}` },
    }), { status: 400 }));

    const error = await hydratePrivateLibraryYouTubeEvidence(inventory(1), {
      apiKey: validApiKey,
      inventorySha256,
      fetcher,
    }).catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      code: "AUTHENTICATION_FAILED",
    } satisfies Partial<PrivateLibraryYouTubeEvidenceError>);
    expect((error as Error).message).toContain("standard Google Cloud API key");
    expect((error as Error).message).not.toContain(validApiKey);
  });

  it("fails closed when YouTube returns fields outside the strict allowlist", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      items: [{
        ...videoResource(videoId(0)),
        canonicalArtist: "invented value",
      }],
    })));

    await expect(hydratePrivateLibraryYouTubeEvidence(inventory(1), {
      apiKey: validApiKey,
      inventorySha256,
      fetcher,
    })).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      message: expect.stringContaining("strict evidence allowlist"),
    } satisfies Partial<PrivateLibraryYouTubeEvidenceError>);
  });
});
