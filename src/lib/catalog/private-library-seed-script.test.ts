import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  bulkPrivateLibraryDatabaseKeys,
  type BulkPrivateLibrarySeedTrack,
} from "@/lib/catalog/private-library-seed";

import {
  assertAttemptedTrackGameplayUnchanged,
  disableIneligibleBulkPrivateLibrary,
  parseBulkPrivateLibrarySeedArguments,
  planBulkPrivateLibrarySchedule,
  retireLegacyPrivateLibrary,
} from "../../../scripts/seed-bulk-private-library";

describe("bulk private-library seed CLI", () => {
  it("parses dry-run and explicit contract paths", () => {
    expect(parseBulkPrivateLibrarySeedArguments([
      "--",
      "--dry-run",
      "--require-at-least-one",
      "--inventory", "inventory.json",
      "--youtube", "youtube.json",
      "--suggestions", "suggestions.json",
      "--release-evidence", "release-evidence.json",
      "--review", "reviewed.json",
      "--checkpoints", "checkpoints",
      "--media-root", "media",
    ])).toEqual({
      help: false,
      dryRun: true,
      requireAtLeastOne: true,
      inventoryPath: "inventory.json",
      youtubePath: "youtube.json",
      suggestionsPath: "suggestions.json",
      releaseEvidencePath: "release-evidence.json",
      reviewPath: "reviewed.json",
      checkpointRoot: "checkpoints",
      mediaRoot: "media",
    });
  });

  it("retires only exact legacy-v1 seed ownership without deleting history", async () => {
    const arrangementUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const dailyUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const packUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const database = {
      arrangement: {
        findMany: vi.fn().mockResolvedValue([{
          id: "legacy-arrangement",
          publicKey: "private-blinding-lights",
          revisions: [{
            id: "legacy-revision",
            stems: [{ mediaAsset: { storageKey: "private/v1/blinding-lights/01.wav" } }],
          }],
        }]),
        updateMany: arrangementUpdateMany,
      },
      dailyPuzzle: { updateMany: dailyUpdateMany },
      pack: {
        findUnique: vi.fn().mockResolvedValue({
          id: "legacy-pack",
          title: "Popular Hits",
          description: "Five locally separated recordings from your private library.",
          published: true,
          items: [{
            revision: { arrangement: { publicKey: "private-blinding-lights" } },
          }],
        }),
        updateMany: packUpdateMany,
      },
    } as unknown as Parameters<typeof retireLegacyPrivateLibrary>[0];

    await expect(retireLegacyPrivateLibrary(database, "2026-08-11")).resolves.toEqual({
      arrangements: 1,
      dailyPuzzles: 1,
      packs: 1,
    });
    expect(arrangementUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["legacy-arrangement"] } },
      data: { status: "DRAFT" },
    });
    expect(dailyUpdateMany).toHaveBeenCalledWith({
      where: {
        revisionId: { in: ["legacy-revision"] },
        dateKey: { gte: "2026-08-11" },
        published: true,
      },
      data: { published: false },
    });
    expect(packUpdateMany).toHaveBeenCalledWith({
      where: { id: "legacy-pack", published: true },
      data: { published: false },
    });
    expect(database).not.toHaveProperty("delete");
  });

  it("leaves lookalike v2 arrangements and packs untouched", async () => {
    const arrangementUpdateMany = vi.fn();
    const dailyUpdateMany = vi.fn();
    const packUpdateMany = vi.fn();
    const database = {
      arrangement: {
        findMany: vi.fn().mockResolvedValue([{
          id: "not-legacy",
          publicKey: "private-blinding-lights",
          revisions: [{
            id: "current-revision",
            stems: [{ mediaAsset: { storageKey: "private/v2/blinding-lights/01.wav" } }],
          }],
        }]),
        updateMany: arrangementUpdateMany,
      },
      dailyPuzzle: { updateMany: dailyUpdateMany },
      pack: {
        findUnique: vi.fn().mockResolvedValue({
          id: "pack",
          title: "Popular Hits",
          description: "Custom user-owned pack",
          published: true,
          items: [{
            revision: { arrangement: { publicKey: "private-blinding-lights" } },
          }],
        }),
        updateMany: packUpdateMany,
      },
    } as unknown as Parameters<typeof retireLegacyPrivateLibrary>[0];

    await expect(retireLegacyPrivateLibrary(database, "2026-08-11")).resolves.toEqual({
      arrangements: 0,
      dailyPuzzles: 0,
      packs: 0,
    });
    expect(arrangementUpdateMany).not.toHaveBeenCalled();
    expect(dailyUpdateMany).not.toHaveBeenCalled();
    expect(packUpdateMany).not.toHaveBeenCalled();
  });

  it("fails closed for previously seeded revisions omitted by the current verified intersection", async () => {
    const revisionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const dailyUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const packUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const ownedArrangement = {
      publicKey: bulkPrivateLibraryDatabaseKeys("dQw4w9WgXcQ").arrangementPublicKey,
      song: { youtubeVideoId: "dQw4w9WgXcQ" },
      revisions: [{ id: "old-revision" }],
    };
    const database = {
      arrangement: {
        findMany: vi.fn().mockResolvedValue([ownedArrangement]),
      },
      arrangementRevision: { updateMany: revisionUpdateMany },
      dailyPuzzle: { updateMany: dailyUpdateMany },
      pack: {
        findUnique: vi.fn().mockResolvedValue({
          id: "private-pack",
          slug: "private-library",
          title: "Private Library",
          description: "Review-approved recordings separated locally for private MusiCue play.",
          published: true,
        }),
        updateMany: packUpdateMany,
      },
    } as unknown as Parameters<typeof disableIneligibleBulkPrivateLibrary>[0];

    await expect(disableIneligibleBulkPrivateLibrary(
      database,
      [],
      "2026-08-11",
    )).resolves.toEqual({ revisions: 1, dailyPuzzles: 1, packs: 1 });
    expect(revisionUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["old-revision"] }, selectable: true },
      data: { selectable: false },
    });
    expect(dailyUpdateMany).toHaveBeenCalledWith({
      where: {
        revisionId: { in: ["old-revision"] },
        dateKey: { gte: "2026-08-11" },
        published: true,
      },
      data: { published: false },
    });
    expect(packUpdateMany).toHaveBeenCalledWith({
      where: { id: "private-pack", published: true },
      data: { published: false },
    });
  });

  it("refuses to rewrite an attempted song's accepted answer", async () => {
    const track = {
      youtubeVideoId: "dQw4w9WgXcQ",
      review: {
        song: {
          title: "Corrected Song",
          artist: "Artist",
          album: "Album",
          releaseYear: 2019,
          titleAliases: [],
          artistAliases: [],
          genres: ["Pop"],
          difficulty: "MEDIUM",
        },
      },
    } as unknown as BulkPrivateLibrarySeedTrack;
    const database = {
      song: {
        findUnique: vi.fn().mockResolvedValue({
          title: "Original Song",
          album: "Album",
          releaseYear: 2019,
          artist: { name: "Artist", aliases: [] },
          answerVariants: [{ value: "Original Song" }],
          genres: [{ genre: { label: "Pop" } }],
          arrangements: [{
            difficulty: "MEDIUM",
            revisions: [{ _count: { attempts: 1 } }],
          }],
        }),
      },
    } as unknown as Parameters<typeof assertAttemptedTrackGameplayUnchanged>[0];

    await expect(assertAttemptedTrackGameplayUnchanged(database, track)).rejects.toThrow(
      "cannot change after an attempt exists",
    );
  });

  it("rotates bulk revisions into current unpublished legacy-owned schedule slots", () => {
    const rows = [
      {
        id: "legacy-today", dateKey: "2026-08-12", puzzleNumber: 1,
        revisionId: "legacy-1", published: false, attemptCount: 0, ownership: "LEGACY" as const,
      },
      {
        id: "legacy-tomorrow", dateKey: "2026-08-13", puzzleNumber: 2,
        revisionId: "legacy-2", published: false, attemptCount: 0, ownership: "LEGACY" as const,
      },
      {
        id: "bulk-1", dateKey: "2026-08-14", puzzleNumber: 6,
        revisionId: "revision-1", published: true, attemptCount: 0, ownership: "BULK" as const,
      },
      {
        id: "bulk-2", dateKey: "2026-08-15", puzzleNumber: 7,
        revisionId: "revision-2", published: true, attemptCount: 0, ownership: "BULK" as const,
      },
      {
        id: "bulk-3", dateKey: "2026-08-16", puzzleNumber: 8,
        revisionId: "revision-3", published: true, attemptCount: 0, ownership: "BULK" as const,
      },
    ];

    expect(planBulkPrivateLibrarySchedule({
      revisionIds: ["revision-1", "revision-2", "revision-3"],
      today: "2026-08-12",
      rows,
    })).toEqual({
      updates: [
        { id: "legacy-today", revisionId: "revision-1", published: true },
        { id: "legacy-tomorrow", revisionId: "revision-2", published: true },
        { id: "bulk-1", revisionId: "revision-3", published: true },
        { id: "bulk-2", revisionId: "legacy-1", published: false },
        { id: "bulk-3", revisionId: "legacy-2", published: false },
      ],
      creates: [],
    });
  });

  it("preserves history, attempted legacy rows, and administrator-owned dates", () => {
    const rows = [
      {
        id: "historical-bulk", dateKey: "2026-08-11", puzzleNumber: 20,
        revisionId: "revision-history", published: true, attemptCount: 1, ownership: "BULK" as const,
      },
      {
        id: "attempted-legacy", dateKey: "2026-08-12", puzzleNumber: 1,
        revisionId: "legacy-attempted", published: false, attemptCount: 1, ownership: "LEGACY" as const,
      },
      {
        id: "admin", dateKey: "2026-08-13", puzzleNumber: 99,
        revisionId: "admin-revision", published: false, attemptCount: 0, ownership: "OTHER" as const,
      },
      {
        id: "available-legacy", dateKey: "2026-08-14", puzzleNumber: 2,
        revisionId: "legacy-available", published: false, attemptCount: 0, ownership: "LEGACY" as const,
      },
    ];

    expect(planBulkPrivateLibrarySchedule({
      revisionIds: ["revision-history", "revision-new-1", "revision-new-2"],
      today: "2026-08-12",
      rows,
    })).toEqual({
      updates: [
        { id: "available-legacy", revisionId: "revision-new-1", published: true },
      ],
      creates: [
        {
          dateKey: "2026-08-15",
          puzzleNumber: 100,
          revisionId: "revision-new-2",
          published: true,
        },
      ],
    });
  });
});
