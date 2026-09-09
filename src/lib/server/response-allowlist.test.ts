import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { adminArrangementDetailDto, adminSongDto } from "@/lib/server/admin-dto";

describe("admin response allowlists", () => {
  it("does not serialize normalized search keys or private storage keys", () => {
    const song = adminSongDto({
      id: "song-id",
      title: "Title",
      releaseYear: 1900,
      youtubeVideoId: "dQw4w9WgXcQ",
      youtubeViewCount: BigInt("123456789"),
      youtubeViewsUpdatedAt: new Date("2026-08-05T12:00:00.000Z"),
      youtubeViewsVerified: true,
      demo: false,
      artworkPath: "artwork/song-id/private-cover.png",
      artist: { name: "Artist", aliases: [{ value: "Alias" }] },
      answerVariants: [{ value: "Answer" }],
      rights: { status: "PUBLIC_DOMAIN" },
      arrangements: [{}],
      normalizedTitle: "secret-normalized-title",
    } as never);
    const detail = adminArrangementDetailDto({
      id: "arrangement-id",
      status: "DRAFT",
      difficulty: "MEDIUM",
      song: { title: "Title", demo: false, artist: { name: "Artist" }, rights: { status: "PUBLIC_DOMAIN" }, genres: [] },
      revisions: [{
        id: "revision-id",
        revisionNumber: 1,
        syncConfirmedAt: null,
        stems: [{
          id: "stem-id", slot: 1, instrument: "Piano", label: "Piano", trimStartMs: 0, trimEndMs: null,
          mediaAsset: { storageKey: "private/answer-bearing-key.wav", durationMs: 24000, sampleRate: 44100, bytes: 1024, checksumSha256: "a".repeat(64) },
        }],
        hints: [],
        validationReports: [],
      }],
    });
    const serialized = JSON.stringify({ song, detail });
    expect(serialized).not.toContain("secret-normalized-title");
    expect(serialized).not.toContain("private/answer-bearing-key.wav");
    expect(serialized).not.toContain("artwork/song-id/private-cover.png");
    expect(song.artworkUrl).toBe("/api/admin/artwork/song-id");
    expect(song.youtubeVideoId).toBe("dQw4w9WgXcQ");
    expect(song.youtubeViewCount).toBe("123456789");
    expect(song.youtubeViewsUpdatedAt).toBe("2026-08-05T12:00:00.000Z");
    expect(song.youtubeViewsVerified).toBe(true);
    expect(detail.stems[0]?.filename).toBe("answer-bearing-key.wav");
  });

  it("does not expose unverified or fixture view counts in admin DTOs", () => {
    const base = {
      id: "song-id",
      title: "Title",
      releaseYear: 2024,
      youtubeViewCount: BigInt(999_999_999),
      youtubeViewsUpdatedAt: new Date("2026-08-05T12:00:00.000Z"),
      artist: { name: "Artist" },
    };

    const unverified = adminSongDto({
      ...base,
      youtubeViewsVerified: false,
      demo: false,
    });
    expect(unverified.youtubeViewCount).toBeNull();
    expect(unverified.youtubeViewsUpdatedAt).toBeNull();
    expect(unverified.youtubeViewsVerified).toBe(false);

    const fixture = adminSongDto({
      ...base,
      youtubeViewsVerified: true,
      demo: true,
    });
    expect(fixture.youtubeViewCount).toBeNull();
    expect(fixture.youtubeViewsUpdatedAt).toBeNull();
    expect(fixture.youtubeViewsVerified).toBe(false);
  });
});
