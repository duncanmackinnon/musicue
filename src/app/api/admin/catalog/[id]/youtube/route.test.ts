import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rejectUnauthenticatedAdmin: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  fetchYouTubeVideoStatistics: vi.fn(),
}));

vi.mock("@/lib/server/admin-api", () => ({
  rejectUnauthenticatedAdmin: mocks.rejectUnauthenticatedAdmin,
}));
vi.mock("@/lib/server/db", () => ({
  database: vi.fn(async () => ({
    song: {
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
      findUniqueOrThrow: mocks.findUniqueOrThrow,
    },
  })),
}));
vi.mock("@/lib/server/youtube", () => ({
  fetchYouTubeVideoStatistics: mocks.fetchYouTubeVideoStatistics,
  YouTubeMetadataError: class YouTubeMetadataError extends Error {},
}));

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectUnauthenticatedAdmin.mockReturnValue(null);
  mocks.findUnique.mockResolvedValue({
    id: "song-1",
    title: "Test Song",
    youtubeVideoId: "testVideo01",
    externalUrl: "https://example.test/old-link",
    updatedAt: new Date("2026-08-05T11:00:00.000Z"),
    answerVariants: [{ value: "Test Song" }, { value: "Tést Song" }],
    artist: { name: "Test Artist", aliases: [{ value: "Fixture Alias" }] },
  });
  mocks.fetchYouTubeVideoStatistics.mockResolvedValue({
    videoId: "testVideo01",
    videoTitle: "Test Artist - Test Song (Official Video)",
    channelTitle: "TestArtistVEVO",
    viewCount: BigInt(123_456_789),
    fetchedAt: new Date("2026-08-05T12:00:00.000Z"),
  });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.findUniqueOrThrow.mockResolvedValue({
    youtubeVideoId: "testVideo01",
    youtubeViewCount: BigInt(123_456_789),
    youtubeViewsUpdatedAt: new Date("2026-08-05T12:00:00.000Z"),
    youtubeViewsVerified: true,
    externalUrl: "https://www.youtube.com/watch?v=testVideo01",
  });
});

describe("POST /api/admin/catalog/[id]/youtube", () => {
  it("marks statistics verified only after an authenticated API refresh", async () => {
    const request = new Request("http://localhost/api/admin/catalog/song-1/youtube", {
      method: "POST",
    }) as NextRequest;

    const response = await POST(request, { params: Promise.resolve({ id: "song-1" }) });

    expect(mocks.rejectUnauthenticatedAdmin).toHaveBeenCalledWith(request, true);
    expect(mocks.fetchYouTubeVideoStatistics).toHaveBeenCalledWith("testVideo01");
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: "song-1",
        youtubeVideoId: "testVideo01",
        updatedAt: new Date("2026-08-05T11:00:00.000Z"),
      },
      data: {
        youtubeViewCount: BigInt(123_456_789),
        youtubeViewsUpdatedAt: new Date("2026-08-05T12:00:00.000Z"),
        youtubeViewsVerified: true,
        externalUrl: "https://www.youtube.com/watch?v=testVideo01",
      },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      youtubeViewCount: "123456789",
      youtubeViewsVerified: true,
      externalUrl: "https://www.youtube.com/watch?v=testVideo01",
    }));
  });

  it("can associate the selected video through an explicit title variant", async () => {
    mocks.fetchYouTubeVideoStatistics.mockResolvedValue({
      videoId: "testVideo01",
      videoTitle: "Test Artist - Tést Song",
      channelTitle: "TestArtistVEVO",
      viewCount: BigInt(123_456_789),
      fetchedAt: new Date("2026-08-05T12:00:00.000Z"),
    });
    const request = new Request("http://localhost/api/admin/catalog/song-1/youtube", {
      method: "POST",
    }) as NextRequest;

    const response = await POST(request, { params: Promise.resolve({ id: "song-1" }) });

    expect(response.status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledOnce();
  });

  it("does not verify statistics if the saved video changes during refresh", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    const request = new Request("http://localhost/api/admin/catalog/song-1/youtube", {
      method: "POST",
    }) as NextRequest;

    const response = await POST(request, { params: Promise.resolve({ id: "song-1" }) });

    expect(response.status).toBe(409);
    expect(mocks.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("returns a safe mismatch without writing provenance", async () => {
    mocks.fetchYouTubeVideoStatistics.mockResolvedValue({
      videoId: "testVideo01",
      videoTitle: "Completely Different Song",
      channelTitle: "Unrelated Channel",
      viewCount: BigInt(999_999_999),
      fetchedAt: new Date("2026-08-05T12:00:00.000Z"),
    });
    const request = new Request("http://localhost/api/admin/catalog/song-1/youtube", {
      method: "POST",
    }) as NextRequest;

    const response = await POST(request, { params: Promise.resolve({ id: "song-1" }) });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "VIDEO_SONG_MISMATCH",
        message: "The selected YouTube video does not match this song and artist",
      },
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});
