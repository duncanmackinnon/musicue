import { describe, expect, it, vi } from "vitest";

import {
  APPLE_ITUNES_MINIMUM_INTERVAL_MS,
  buildPrivateLibraryIdentitySuggestions,
  createAppleItunesSearchClient,
  deriveIdentitySearchQueries,
  emptyAppleSearchCache,
  parseAppleItunesSearchResponse,
  scoreIdentitySuggestion,
  type AppleItunesSearchClient,
  type AppleItunesSong,
} from "@/lib/catalog/private-library-identity-suggestions";
import type { PrivateLibraryInventory } from "@/lib/catalog/private-library-inventory";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";

const VIDEO_ID = "bpOSxM0rNPM";
const SOURCE_SHA256 = "a".repeat(64);
const INVENTORY_SHA256 = "b".repeat(64);
const YOUTUBE_SHA256 = "c".repeat(64);

const appleSong = (overrides: Partial<AppleItunesSong> = {}): AppleItunesSong => ({
  trackId: 123456789,
  trackName: "Do I Wanna Know?",
  artistName: "Arctic Monkeys",
  collectionName: "AM",
  releaseDate: "2013-06-19T12:00:00Z",
  primaryGenreName: "Alternative",
  trackViewUrl: "https://music.apple.com/us/album/do-i-wanna-know/663097964?i=663097978",
  trackTimeMillis: 272394,
  ...overrides,
});

const inventory = (): PrivateLibraryInventory => ({
  schemaVersion: 1,
  sourceRoot: "var/source-audio/private",
  entries: [{
    youtubeVideoId: VIDEO_ID,
    source: {
      relativePath: `Arctic Monkeys - Do I Wanna Know？ (Official Video) [${VIDEO_ID}].mp3`,
      sha256: SOURCE_SHA256,
      bytes: 4_000_000,
      extension: ".mp3",
      durationSeconds: 272.4,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 0,
    },
    status: "AWAITING_METADATA",
  }],
});

const youtubeEvidence = (youtube: null | {
  videoId: string;
  videoTitle: string;
  channelId: string;
} = {
  videoId: VIDEO_ID,
  videoTitle: "Arctic Monkeys - Do I Wanna Know? (Official Video)",
  channelId: "UC-KTRBl9_6AX10-Y7IKwKdw",
}) => ({
  inventorySha256: INVENTORY_SHA256,
  entries: [{
    youtubeVideoId: VIDEO_ID,
    source: { sha256: SOURCE_SHA256 },
    youtube,
  }],
});

describe("Apple iTunes evidence parsing", () => {
  it("retains only allowlisted song fields and ignores malformed results", () => {
    const parsed = parseAppleItunesSearchResponse({
      resultCount: 2,
      requestId: "not-allowlisted",
      results: [{
        ...appleSong(),
        kind: "song",
        previewUrl: "https://example.test/preview.m4a",
        artworkUrl100: "https://example.test/art.jpg",
      }, {
        trackId: 2,
        trackName: "Missing required evidence",
      }],
    });

    expect(parsed).toEqual([appleSong()]);
    expect(parsed[0]).not.toHaveProperty("previewUrl");
    expect(parsed[0]).not.toHaveProperty("artworkUrl100");
  });

  it("sends the documented music/song query and spaces live calls by 3.1 seconds", async () => {
    let now = 0;
    const sleep = vi.fn(async (milliseconds: number) => {
      now += milliseconds;
    });
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      resultCount: 1,
      results: [{ ...appleSong(), kind: "song" }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const client = createAppleItunesSearchClient({
      fetcher,
      clock: () => new Date(now),
      sleep,
    });

    await client.search("Arctic Monkeys Do I Wanna Know", { country: "CA", limit: 25 });
    await client.search("a second raw title", { country: "CA", limit: 25 });

    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(APPLE_ITUNES_MINIMUM_INTERVAL_MS);
    const firstUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(firstUrl.origin + firstUrl.pathname).toBe("https://itunes.apple.com/search");
    expect(Object.fromEntries(firstUrl.searchParams)).toMatchObject({
      term: "Arctic Monkeys Do I Wanna Know",
      country: "CA",
      media: "music",
      entity: "song",
      limit: "25",
    });
  });
});

describe("identity suggestion scoring", () => {
  it("uses exact normalized token phrases and explains every agreement", () => {
    const score = scoreIdentitySuggestion(
      appleSong(),
      "Arctic Monkeys - Do I Wanna Know？ (Official Video)",
      "Arctic Monkeys — Do I Wanna Know? (Official Video)",
    );

    expect(score.confidence).toBe("HIGH");
    expect(score.score).toBe(100);
    expect(score.reasons).toEqual([
      "TITLE_EXACT_IN_SOURCE_FILENAME",
      "ARTIST_EXACT_IN_SOURCE_FILENAME",
      "TITLE_EXACT_IN_YOUTUBE_TITLE",
      "ARTIST_EXACT_IN_YOUTUBE_TITLE",
    ]);
    expect(scoreIdentitySuggestion(
      appleSong({ trackName: "Do You Wanna Know", artistName: "The Monkeys" }),
      "Arctic Monkeys - Do I Wanna Know",
      "Arctic Monkeys - Do I Wanna Know",
    )).toMatchObject({ confidence: "NONE", score: 0 });
  });

  it("derives queries only from the filename and raw YouTube title, deduplicating exact normalized forms", () => {
    expect(deriveIdentitySearchQueries({
      relativePath: `Arctic Monkeys - Do I Wanna Know? [${VIDEO_ID}].mp3`,
      videoId: VIDEO_ID,
      youtubeVideoTitle: "Arctic Monkeys — Do I Wanna Know?",
    })).toEqual([{
      term: "Arctic Monkeys - Do I Wanna Know?",
      origins: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
    }]);
  });
});

describe("private-library identity suggestion pipeline", () => {
  it("binds suggestions to source and YouTube identity while keeping every result review-only", async () => {
    const search = vi.fn<AppleItunesSearchClient["search"]>(async () => ({
      fetchedAt: "2026-08-11T12:00:00.000Z",
      songs: [appleSong()],
    }));
    const onCacheChanged = vi.fn(async () => undefined);
    const first = await buildPrivateLibraryIdentitySuggestions({
      inventory: inventory(),
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence: youtubeEvidence(),
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      cache: emptyAppleSearchCache(),
      client: { search },
      country: "CA",
      queryLimit: 25,
      onCacheChanged,
    });

    expect(search).toHaveBeenCalledOnce();
    expect(onCacheChanged).toHaveBeenCalledOnce();
    expect(first.suggestions.entries[0]).toMatchObject({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: SOURCE_SHA256,
      youtubeApprovalFingerprint: youtubeApprovalFingerprint({
        videoId: VIDEO_ID,
        videoTitle: "Arctic Monkeys - Do I Wanna Know? (Official Video)",
        channelId: "UC-KTRBl9_6AX10-Y7IKwKdw",
      }),
      youtubeEvidenceStatus: "BOUND",
      status: "SUGGESTIONS_READY",
    });
    expect(first.suggestions.entries[0]?.candidates[0]).toMatchObject({
      confidence: "HIGH",
      suggestedReleaseYear: 2013,
      reviewRequired: true,
      releaseYearEvidence: { warning: "CATALOG_DATE_REQUIRES_REVIEW" },
    });
    expect(first.suggestions.entries[0]).not.toHaveProperty("decision");
    expect(first.suggestions.entries[0]).not.toHaveProperty("reviewedAt");

    const cachedSearch = vi.fn<AppleItunesSearchClient["search"]>(async () => {
      throw new Error("cache should prevent a live request");
    });
    const second = await buildPrivateLibraryIdentitySuggestions({
      inventory: inventory(),
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence: youtubeEvidence(),
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      cache: first.cache,
      client: { search: cachedSearch },
      country: "CA",
      queryLimit: 25,
    });
    expect(cachedSearch).not.toHaveBeenCalled();
    expect(second.suggestions).toEqual(first.suggestions);
  });

  it("uses only the filename and keeps the identity pending when YouTube evidence is unavailable", async () => {
    const search = vi.fn<AppleItunesSearchClient["search"]>(async () => ({
      fetchedAt: "2026-08-11T12:00:00.000Z",
      songs: [],
    }));
    const result = await buildPrivateLibraryIdentitySuggestions({
      inventory: inventory(),
      inventorySha256: INVENTORY_SHA256,
      client: { search },
    });

    expect(search).toHaveBeenCalledOnce();
    expect(search).toHaveBeenCalledWith(
      "Arctic Monkeys - Do I Wanna Know？ (Official Video)",
      { country: "US", limit: 25 },
    );
    expect(result.suggestions.entries[0]).toEqual({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: SOURCE_SHA256,
      youtubeApprovalFingerprint: null,
      youtubeEvidenceStatus: "PENDING",
      status: "NO_MATCHES",
      queries: [{
        term: "Arctic Monkeys - Do I Wanna Know？ (Official Video)",
        origins: ["SOURCE_FILENAME"],
        cacheKey: expect.stringMatching(/^[a-f\d]{64}$/u),
        fetchedAt: "2026-08-11T12:00:00.000Z",
      }],
      candidates: [],
    });
    expect(result.suggestions.youtubeEvidenceSha256).toBeNull();
    expect(result.suggestions.summary.pendingYouTubeEvidence).toBe(1);
  });

  it("rejects stale evidence instead of silently re-associating a source", async () => {
    await expect(buildPrivateLibraryIdentitySuggestions({
      inventory: inventory(),
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence: { ...youtubeEvidence(), inventorySha256: "d".repeat(64) },
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      client: { search: vi.fn() },
    })).rejects.toThrow("exact inventory");
  });
});
