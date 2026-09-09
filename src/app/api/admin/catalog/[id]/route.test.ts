import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rejectUnauthenticatedAdmin: vi.fn(),
  findUnique: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  publishedRevision: vi.fn(),
  artistFindFirst: vi.fn(),
  artistCreate: vi.fn(),
  artistUpdate: vi.fn(),
  artistAliasDeleteMany: vi.fn(),
  artistAliasCreateMany: vi.fn(),
  songUpdate: vi.fn(),
  songUpdateMany: vi.fn(),
  answerVariantDeleteMany: vi.fn(),
  answerVariantCreateMany: vi.fn(),
  validationDeleteMany: vi.fn(),
}));

const existingSong = {
  id: "song-1",
  slug: "test-song",
  title: "Test Song",
  normalizedTitle: "test song",
  artistId: "artist-1",
  releaseYear: 2024,
  youtubeVideoId: "testVideo01",
  externalUrl: "https://www.youtube.com/watch?v=testVideo01",
  artist: {
    id: "artist-1",
    name: "Test Artist",
    normalizedName: "test artist",
    aliases: [],
  },
  answerVariants: [{
    value: "Test Song",
    normalizedValue: "test song",
    kind: "TITLE",
  }],
};

vi.mock("@/lib/server/admin-api", () => ({
  rejectUnauthenticatedAdmin: mocks.rejectUnauthenticatedAdmin,
}));
vi.mock("@/lib/server/admin-dto", () => ({
  adminSongDto: vi.fn((song: { id: string }) => ({ id: song.id })),
}));
vi.mock("@/lib/server/db", () => ({
  database: vi.fn(async () => ({
    song: {
      findUnique: mocks.findUnique,
      findUniqueOrThrow: mocks.findUniqueOrThrow,
    },
    artist: { findFirst: mocks.artistFindFirst },
    arrangementRevision: { findFirst: mocks.publishedRevision },
    $transaction: vi.fn(async (callback: (client: unknown) => unknown) => callback({
      artist: {
        findFirst: mocks.artistFindFirst,
        create: mocks.artistCreate,
        update: mocks.artistUpdate,
      },
      artistAlias: {
        deleteMany: mocks.artistAliasDeleteMany,
        createMany: mocks.artistAliasCreateMany,
      },
      song: {
        update: mocks.songUpdate,
        updateMany: mocks.songUpdateMany,
      },
      answerVariant: {
        deleteMany: mocks.answerVariantDeleteMany,
        createMany: mocks.answerVariantCreateMany,
      },
      validationReport: { deleteMany: mocks.validationDeleteMany },
      genre: { upsert: vi.fn() },
      songGenre: { deleteMany: vi.fn(), createMany: vi.fn() },
      rightsRecord: { upsert: vi.fn() },
    })),
  })),
}));

import { PATCH } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectUnauthenticatedAdmin.mockReturnValue(null);
  mocks.findUnique.mockResolvedValue(existingSong);
  mocks.findUniqueOrThrow.mockResolvedValue(existingSong);
  mocks.publishedRevision.mockResolvedValue(null);
  mocks.artistFindFirst.mockImplementation(async ({ where }: { where: { normalizedName: string } }) =>
    where.normalizedName === existingSong.artist.normalizedName ? existingSong.artist : null);
  mocks.artistCreate.mockResolvedValue({ id: "artist-2" });
  mocks.songUpdateMany.mockResolvedValue({ count: 1 });
});

async function patchSong(payload: Record<string, unknown>) {
  const request = new Request("http://localhost/api/admin/catalog/song-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }) as NextRequest;
  return PATCH(request, { params: Promise.resolve({ id: "song-1" }) });
}

describe("PATCH /api/admin/catalog/[id] YouTube provenance", () => {
  it.each([
    ["title", { title: "Changed Song" }],
    ["primary artist", { artist: "Changed Artist" }],
    ["release year", { releaseYear: 2023 }],
    ["video ID", { youtubeVideoId: "newVideo001" }],
    ["external URL", { externalUrl: "https://example.test/divergent-link" }],
    ["title variants", { answerVariants: ["Test Song", "Alternate Title"] }],
  ])("clears count, timestamp, and provenance when %s actually changes", async (_label, payload) => {
    const response = await patchSong(payload);

    expect(response.status).toBe(200);
    expect(mocks.songUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "song-1" },
      data: expect.objectContaining({
        youtubeViewCount: null,
        youtubeViewsUpdatedAt: null,
        youtubeViewsVerified: false,
      }),
    }));
  });

  it.each([
    ["title", { title: existingSong.title }],
    ["primary artist", { artist: existingSong.artist.name }],
    ["release year", { releaseYear: existingSong.releaseYear }],
    ["video ID", { youtubeVideoId: existingSong.youtubeVideoId }],
    ["external URL", { externalUrl: existingSong.externalUrl }],
    ["title variants", { answerVariants: ["Test Song"] }],
  ])("preserves provenance when the same %s is resubmitted", async (_label, payload) => {
    const response = await patchSong(payload);

    expect(response.status).toBe(200);
    const data = mocks.songUpdate.mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(data).not.toHaveProperty("youtubeViewCount");
    expect(data).not.toHaveProperty("youtubeViewsUpdatedAt");
    expect(data).not.toHaveProperty("youtubeViewsVerified");
  });

  it("compares submitted aliases with a resolved target artist and preserves its songs when unchanged", async () => {
    const targetArtist = {
      id: "artist-2",
      name: "Target Artist",
      normalizedName: "target artist",
      aliases: [{ value: "Target Alias", normalizedValue: "target alias" }],
    };
    mocks.artistFindFirst.mockResolvedValue(targetArtist);

    const response = await patchSong({
      artist: "Target Artist",
      artistAliases: ["Target Alias"],
    });

    expect(response.status).toBe(200);
    expect(mocks.songUpdateMany).not.toHaveBeenCalled();
  });

  it("invalidates every target-artist song when submitted target aliases actually change", async () => {
    const targetArtist = {
      id: "artist-2",
      name: "Target Artist",
      normalizedName: "target artist",
      aliases: [{ value: "Target Alias", normalizedValue: "target alias" }],
    };
    mocks.artistFindFirst.mockResolvedValue(targetArtist);

    const response = await patchSong({
      artist: "Target Artist",
      artistAliases: ["Changed Target Alias"],
    });

    expect(response.status).toBe(200);
    expect(mocks.songUpdateMany).toHaveBeenCalledWith({
      where: { artistId: "artist-2" },
      data: {
        youtubeViewCount: null,
        youtubeViewsUpdatedAt: null,
        youtubeViewsVerified: false,
      },
    });
  });
});
