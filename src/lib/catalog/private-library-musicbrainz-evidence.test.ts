import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { privateLibraryIdentitySuggestionsSchema } from "@/lib/catalog/private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "@/lib/catalog/private-library-inventory";
import {
  buildPrivateLibraryMusicBrainzEvidence,
  createMusicBrainzSearchClient,
  emptyMusicBrainzSearchCache,
  MUSICBRAINZ_DEFAULT_INTERVAL_MS,
  parseMusicBrainzRecordingSearchResponse,
  prefetchPrivateLibraryMusicBrainzEvidence,
  type MusicBrainzRecording,
  type MusicBrainzSearchClient,
} from "@/lib/catalog/private-library-musicbrainz-evidence";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";
import { privateLibraryYouTubeEvidenceSchema } from "@/lib/server/private-library-youtube-evidence";

const VIDEO_ID = "bpOSxM0rNPM";
const SOURCE_SHA256 = "a".repeat(64);
const INVENTORY_SHA256 = "b".repeat(64);
const YOUTUBE_SHA256 = "c".repeat(64);
const SUGGESTIONS_SHA256 = "d".repeat(64);
const RECORDING_ID = "12345678-1234-4123-8123-123456789abc";
const RELEASE_GROUP_ID = "87654321-4321-4321-8321-cba987654321";
const VIDEO_TITLE = "Arctic Monkeys - Do I Wanna Know? (Official Video)";
const CHANNEL_ID = "UC-KTRBl9_6AX10-Y7IKwKdw";
const FINGERPRINT = youtubeApprovalFingerprint({
  videoId: VIDEO_ID,
  videoTitle: VIDEO_TITLE,
  channelId: CHANNEL_ID,
});

const inventory = privateLibraryInventorySchema.parse({
  schemaVersion: 1,
  sourceRoot: "var/source-audio/private",
  entries: [{
    youtubeVideoId: VIDEO_ID,
    source: {
      relativePath: `Arctic Monkeys - Do I Wanna Know [${VIDEO_ID}].mp3`,
      sha256: SOURCE_SHA256,
      bytes: 4_000_000,
      extension: ".mp3",
      durationSeconds: 272.4,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 60,
    },
    status: "AWAITING_METADATA",
  }],
});

const youtubeEvidence = privateLibraryYouTubeEvidenceSchema.parse({
  schemaVersion: 1,
  evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA",
  provider: "YOUTUBE_DATA_API_V3",
  generatedAt: "2026-08-11T12:00:00.000Z",
  inventorySha256: INVENTORY_SHA256,
  sourceRoot: inventory.sourceRoot,
  entries: [{
    youtubeVideoId: VIDEO_ID,
    source: inventory.entries[0]!.source,
    youtube: {
      videoId: VIDEO_ID,
      videoTitle: VIDEO_TITLE,
      channelTitle: "Arctic Monkeys",
      channelId: CHANNEL_ID,
      viewCount: "2000000000",
      publishedAt: "2013-06-18T00:00:00.000Z",
      duration: "PT4M26S",
      fetchedAt: "2026-08-11T12:00:00.000Z",
      publicAvailability: {
        privacyStatus: "public",
        embeddable: true,
        publicStatsViewable: true,
      },
    },
  }],
  missingVideoIds: [],
});

const suggestions = privateLibraryIdentitySuggestionsSchema.parse({
  schemaVersion: 1,
  evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS",
  provider: "APPLE_ITUNES_SEARCH_API",
  inventorySha256: INVENTORY_SHA256,
  youtubeEvidenceSha256: YOUTUBE_SHA256,
  country: "US",
  queryLimit: 25,
  entries: [{
    youtubeVideoId: VIDEO_ID,
    sourceSha256: SOURCE_SHA256,
    youtubeApprovalFingerprint: FINGERPRINT,
    youtubeEvidenceStatus: "BOUND",
    status: "SUGGESTIONS_READY",
    queries: [{
      term: "Arctic Monkeys - Do I Wanna Know?",
      origins: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
      cacheKey: "e".repeat(64),
      fetchedAt: "2026-08-11T12:00:00.000Z",
    }],
    candidates: [{
      apple: {
        trackId: 123456789,
        trackName: "Do I Wanna Know?",
        artistName: "Arctic Monkeys",
        collectionName: "AM",
        releaseDate: "2013-01-01T00:00:00Z",
        primaryGenreName: "Alternative",
        trackViewUrl: "https://music.apple.com/us/song/example/123456789",
        trackTimeMillis: 272_000,
      },
      evidenceUrl: "https://music.apple.com/us/song/example/123456789",
      suggestedReleaseYear: 2013,
      releaseYearEvidence: {
        kind: "APPLE_CATALOG_RELEASE_DATE",
        releaseDate: "2013-01-01T00:00:00Z",
        warning: "CATALOG_DATE_REQUIRES_REVIEW",
      },
      confidence: "HIGH",
      score: 100,
      reasons: [
        "TITLE_EXACT_IN_SOURCE_FILENAME",
        "ARTIST_EXACT_IN_SOURCE_FILENAME",
        "TITLE_EXACT_IN_YOUTUBE_TITLE",
        "ARTIST_EXACT_IN_YOUTUBE_TITLE",
      ],
      exactAgreement: {
        sourceFilename: { title: true, artist: true },
        youtubeVideoTitle: { title: true, artist: true },
      },
      discoveredBy: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
      reviewRequired: true,
    }],
  }],
  summary: {
    files: 1,
    searched: 1,
    pendingYouTubeEvidence: 0,
    withSuggestions: 1,
    highConfidenceCandidates: 1,
  },
});

const recording = (overrides: Partial<MusicBrainzRecording> = {}): MusicBrainzRecording => ({
  recordingId: RECORDING_ID,
  title: "Do I Wanna Know?",
  artistCredit: "Arctic Monkeys",
  score: 100,
  firstReleaseDate: "2013-06-19",
  firstReleaseYear: 2013,
  releaseGroupIds: [RELEASE_GROUP_ID],
  evidenceUrl: `https://musicbrainz.org/recording/${RECORDING_ID}`,
  ...overrides,
});

describe("MusicBrainz recording evidence", () => {
  it("keeps only allowlisted recording, release-group, score, and original-date fields", () => {
    const parsed = parseMusicBrainzRecordingSearchResponse({
      created: "not retained",
      recordings: [{
        id: RECORDING_ID,
        score: "100",
        title: "Do I Wanna Know?",
        secret: "not retained",
        "artist-credit": [{
          name: "Arctic Monkeys",
          artist: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Arctic Monkeys" },
          joinphrase: "",
        }],
        "first-release-date": "2013-06-19",
        releases: [{
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          "release-group": { id: RELEASE_GROUP_ID, title: "AM" },
        }],
      }],
    });

    expect(parsed).toEqual([recording()]);
    expect(parsed[0]).not.toHaveProperty("secret");
    expect(parsed[0]).not.toHaveProperty("releases");
  });

  it("uses the official recording search, descriptive User-Agent, and one-second rate limit", async () => {
    let now = 0;
    const sleep = vi.fn(async (milliseconds: number) => {
      now += milliseconds;
    });
    const fetcher = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ recordings: [] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const client = createMusicBrainzSearchClient({
      fetcher,
      clock: () => new Date(now),
      sleep,
    });

    await client.searchRecording({ title: "Do I Wanna Know?", artist: "Arctic Monkeys", limit: 25 });
    await client.searchRecording({ title: "R U Mine?", artist: "Arctic Monkeys", limit: 25 });

    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(MUSICBRAINZ_DEFAULT_INTERVAL_MS);
    const firstUrl = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(firstUrl.origin + firstUrl.pathname).toBe("https://musicbrainz.org/ws/2/recording/");
    expect(firstUrl.searchParams.get("query")).toBe(
      'recording:"Do I Wanna Know?" AND artist:"Arctic Monkeys"',
    );
    expect(firstUrl.searchParams.get("fmt")).toBe("json");
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get("user-agent")).toMatch(/^MusiCue\/0\.1\.0 \(.+https:\/\//u);
  });

  it("emits one exact, hash-bound original-release match and reuses its cache", async () => {
    const searchRecording = vi.fn<MusicBrainzSearchClient["searchRecording"]>(async () => ({
      fetchedAt: "2026-08-11T12:00:00.000Z",
      recordings: [recording()],
    }));
    const onCacheChanged = vi.fn(async () => undefined);
    const first = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      cache: emptyMusicBrainzSearchCache(),
      client: { searchRecording },
      onCacheChanged,
      clock: () => new Date("2026-08-11T12:00:00.000Z"),
    });

    expect(searchRecording).toHaveBeenCalledOnce();
    expect(onCacheChanged).toHaveBeenCalledOnce();
    expect(first.evidence.entries[0]).toMatchObject({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: SOURCE_SHA256,
      youtubeApprovalFingerprint: FINGERPRINT,
      status: "MATCHED",
      appleIdentity: { title: "Do I Wanna Know?", artist: "Arctic Monkeys" },
      matches: [{ firstReleaseDate: "2013-06-19", firstReleaseYear: 2013 }],
    });
    expect(first.evidence.summary).toEqual({
      files: 1,
      matched: 1,
      ambiguous: 0,
      incomplete: 0,
      unresolved: 0,
    });

    const cachedSearch = vi.fn<MusicBrainzSearchClient["searchRecording"]>(async () => {
      throw new Error("cache should prevent a live request");
    });
    const second = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      cache: first.cache,
      client: { searchRecording: cachedSearch },
      clock: () => new Date("2026-08-11T12:05:00.000Z"),
    });
    expect(cachedSearch).not.toHaveBeenCalled();
    expect(second.evidence.entries[0]?.status).toBe("MATCHED");
  });

  it("prefetches filename-exact Apple identities without emitting selected-video evidence", async () => {
    const pendingSuggestions = privateLibraryIdentitySuggestionsSchema.parse({
      ...suggestions,
      youtubeEvidenceSha256: null,
      entries: [{
        ...suggestions.entries[0]!,
        youtubeApprovalFingerprint: null,
        youtubeEvidenceStatus: "PENDING",
        queries: [{
          ...suggestions.entries[0]!.queries[0]!,
          origins: ["SOURCE_FILENAME"],
        }],
        candidates: [{
          ...suggestions.entries[0]!.candidates[0]!,
          confidence: "MEDIUM",
          score: 50,
          reasons: [
            "TITLE_EXACT_IN_SOURCE_FILENAME",
            "ARTIST_EXACT_IN_SOURCE_FILENAME",
            "YOUTUBE_EVIDENCE_PENDING",
          ],
          exactAgreement: {
            sourceFilename: { title: true, artist: true },
            youtubeVideoTitle: null,
          },
          discoveredBy: ["SOURCE_FILENAME"],
        }],
      }],
      summary: {
        files: 1,
        searched: 1,
        pendingYouTubeEvidence: 1,
        withSuggestions: 1,
        highConfidenceCandidates: 0,
      },
    });
    const searchRecording = vi.fn<MusicBrainzSearchClient["searchRecording"]>(async () => ({
      fetchedAt: "2026-08-11T12:00:00.000Z",
      recordings: [recording()],
    }));
    const result = await prefetchPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      suggestions: pendingSuggestions,
      client: { searchRecording },
    });

    expect(result).toMatchObject({
      eligibleFiles: 1,
      ambiguousFiles: 0,
      unmatchedFiles: 0,
      liveRequests: 1,
    });
    expect(result.cache.entries[0]?.recordings[0]?.firstReleaseYear).toBe(2013);
    expect(result).not.toHaveProperty("evidence");
  });

  it("selects the earliest complete exact recording and audits both tie-breakers", async () => {
    const higherScoreTie = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      client: {
        searchRecording: async () => ({
          fetchedAt: "2026-08-11T12:00:00.000Z",
          recordings: [
            recording(),
            recording({
              recordingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              evidenceUrl: "https://musicbrainz.org/recording/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              score: 90,
            }),
            recording({
              recordingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              evidenceUrl: "https://musicbrainz.org/recording/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              firstReleaseDate: "2019-01-01",
              firstReleaseYear: 2019,
            }),
          ],
        }),
      },
    });
    expect(higherScoreTie.evidence.entries[0]).toMatchObject({
      status: "MATCHED",
      selectedRecordingId: RECORDING_ID,
      selectionReasons: [
        "EARLIEST_COMPLETE_FIRST_RELEASE_DATE",
        "HIGHER_SEARCH_SCORE_TIE_BREAK",
      ],
    });
    expect(higherScoreTie.evidence.entries[0]?.matches).toHaveLength(3);

    const recordingIdTie = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      client: {
        searchRecording: async () => ({
          fetchedAt: "2026-08-11T12:00:00.000Z",
          recordings: [
            recording(),
            recording({
              recordingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              evidenceUrl: "https://musicbrainz.org/recording/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            }),
          ],
        }),
      },
    });
    expect(recordingIdTie.evidence.entries[0]).toMatchObject({
      selectedRecordingId: RECORDING_ID,
      selectionReasons: [
        "EARLIEST_COMPLETE_FIRST_RELEASE_DATE",
        "RECORDING_ID_TIE_BREAK",
      ],
    });
  });

  it("fails closed when an earlier exact-name recording is not corroborated by Apple", async () => {
    const result = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      client: {
        searchRecording: async () => ({
          fetchedAt: "2026-08-11T12:00:00.000Z",
          recordings: [
            recording({
              recordingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              evidenceUrl: "https://musicbrainz.org/recording/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              firstReleaseDate: "2011-01-01",
              firstReleaseYear: 2011,
            }),
            recording(),
          ],
        }),
      },
    });

    expect(result.evidence.entries[0]).toMatchObject({
      status: "RELEASE_DATE_CONFLICT",
      selectedRecordingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      selectionReasons: ["EARLIEST_COMPLETE_FIRST_RELEASE_DATE"],
      releaseYearChecks: {
        selectedFirstReleaseYear: 2011,
        appleCatalogueYear: 2013,
        selectedVideoUploadYear: 2013,
        passes: false,
      },
    });
    expect(result.evidence.summary).toMatchObject({ matched: 0, unresolved: 1 });
  });

  it("fails closed for incomplete or implausibly late original-release evidence", async () => {
    const incomplete = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      client: {
        searchRecording: async () => ({
          fetchedAt: "2026-08-11T12:00:00.000Z",
          recordings: [recording({ firstReleaseDate: null, firstReleaseYear: null })],
        }),
      },
    });
    expect(incomplete.evidence.entries[0]?.status).toBe("EXACT_MATCH_MISSING_RELEASE_DATE");

    const earlyAppleSuggestions = privateLibraryIdentitySuggestionsSchema.parse({
      ...suggestions,
      entries: [{
        ...suggestions.entries[0]!,
        candidates: [{
          ...suggestions.entries[0]!.candidates[0]!,
          apple: {
            ...suggestions.entries[0]!.candidates[0]!.apple,
            releaseDate: "2012-01-01T00:00:00Z",
          },
          suggestedReleaseYear: 2012,
          releaseYearEvidence: {
            ...suggestions.entries[0]!.candidates[0]!.releaseYearEvidence,
            releaseDate: "2012-01-01T00:00:00Z",
          },
        }],
      }],
    });
    const conflict = await buildPrivateLibraryMusicBrainzEvidence({
      inventory,
      inventorySha256: INVENTORY_SHA256,
      youtubeEvidence,
      youtubeEvidenceSha256: YOUTUBE_SHA256,
      suggestions: earlyAppleSuggestions,
      identitySuggestionsSha256: SUGGESTIONS_SHA256,
      client: {
        searchRecording: async () => ({
          fetchedAt: "2026-08-11T12:00:00.000Z",
          recordings: [recording({
            firstReleaseDate: "2014-01-01",
            firstReleaseYear: 2014,
          })],
        }),
      },
    });
    expect(conflict.evidence.entries[0]).toMatchObject({
      status: "RELEASE_DATE_CONFLICT",
      releaseYearChecks: {
        selectedFirstReleaseYear: 2014,
        appleCatalogueYear: 2012,
        selectedVideoUploadYear: 2013,
        passes: false,
      },
    });
  });
});
