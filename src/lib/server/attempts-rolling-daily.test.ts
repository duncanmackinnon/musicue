import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dailyPuzzleFindFirst: vi.fn(),
  dailyPuzzleFindUnique: vi.fn(),
  dailyPuzzleFindMany: vi.fn(),
  dailyPuzzleAggregate: vi.fn(),
  dailyPuzzleCreate: vi.fn(),
  dailyPuzzleUpdate: vi.fn(),
  revisionFindMany: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({
    dailyPuzzle: {
      findFirst: mocks.dailyPuzzleFindFirst,
      findUnique: mocks.dailyPuzzleFindUnique,
      findMany: mocks.dailyPuzzleFindMany,
      aggregate: mocks.dailyPuzzleAggregate,
      create: mocks.dailyPuzzleCreate,
      update: mocks.dailyPuzzleUpdate,
    },
    arrangementRevision: {
      findMany: mocks.revisionFindMany,
    },
  }),
}));

import { getTodayPuzzle } from "@/lib/server/attempts";

const revision = (id: string, songId = id) => ({ id, arrangement: { songId } });
const recent = (songId: string) => ({ revision: { arrangement: { songId } } });

function makePuzzleRow(dateKey: string, puzzleNumber: number, revisionId: string) {
  return {
    id: `daily-${dateKey}`,
    dateKey,
    puzzleNumber,
    revisionId,
    published: true,
    createdAt: new Date(`${dateKey}T00:00:00.000Z`),
    revision: {
      id: revisionId,
      arrangementId: `arr-${revisionId}`,
      revisionNumber: 1,
      baseScore: 1000,
      extraStemPenalty: 125,
      wrongGuessPenalty: 50,
      defaultHintPenalty: 75,
      minimumSolvedScore: 100,
      durationMs: 24_000,
      arrangement: {
        song: {
          releaseYear: 2005,
          youtubeViewCount: BigInt(100_000_000),
          youtubeViewsVerified: true,
          demo: false,
        },
      },
      stems: [
        { slot: 1, instrument: "Drums", label: "Drums" },
      ],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dailyPuzzleFindMany.mockResolvedValue([]);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-23T18:00:00.000Z"));
  vi.stubEnv("PUZZLE_TIME_ZONE", "UTC");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("getTodayPuzzle rolling auto-replenishment", () => {
  it("returns an already-published daily puzzle without creating a new row", async () => {
    const existing = makePuzzleRow("2026-11-23", 40, "rev-1");
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(existing);

    const puzzle = await getTodayPuzzle();
    expect(puzzle).toBe(existing);
    expect(mocks.revisionFindMany).not.toHaveBeenCalled();
    expect(mocks.dailyPuzzleCreate).not.toHaveBeenCalled();
  });

  it("auto-creates a published daily puzzle avoiding recent repeats when today has no scheduled row", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([
      revision("rev-recent-1"),
      revision("rev-recent-2"),
      revision("rev-fresh"),
    ]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleFindMany.mockResolvedValueOnce([
      recent("rev-recent-1"),
      recent("rev-recent-2"),
    ]);
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 28 } });
    const created = makePuzzleRow("2026-11-23", 29, "rev-fresh");
    mocks.dailyPuzzleCreate.mockResolvedValueOnce(created);

    const puzzle = await getTodayPuzzle();
    expect(puzzle).toBe(created);
    expect(mocks.dailyPuzzleCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        dateKey: "2026-11-23",
        puzzleNumber: 29,
        revisionId: "rev-fresh",
        published: true,
      },
    }));
  });

  it("recovers from a concurrent P2002 race on dateKey or puzzleNumber", async () => {
    const winner = makePuzzleRow("2026-11-23", 29, "rev-fresh");
    mocks.dailyPuzzleFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    mocks.revisionFindMany.mockResolvedValueOnce([revision("rev-fresh")]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 28 } });
    mocks.dailyPuzzleCreate.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    const puzzle = await getTodayPuzzle();
    expect(puzzle).toBe(winner);
  });

  it("publishes an unpublished zero-attempt row scheduled for today", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([revision("rev-a"), revision("rev-b")]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce({
      id: "draft-today",
      revisionId: "rev-b",
      published: false,
      _count: { attempts: 0 },
    });
    const updated = makePuzzleRow("2026-11-23", 29, "rev-b");
    mocks.dailyPuzzleUpdate.mockResolvedValueOnce(updated);

    const puzzle = await getTodayPuzzle();
    expect(puzzle).toBe(updated);
    expect(mocks.dailyPuzzleUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "draft-today" },
      data: { revisionId: "rev-b", published: true },
    }));
  });

  it("repairs an inaccessible published row before anyone has started it", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([revision("working-revision")]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce({ id: "today", revisionId: "retired-revision", published: true, _count: { attempts: 0 } });
    const updated = makePuzzleRow("2026-11-23", 30, "working-revision");
    mocks.dailyPuzzleUpdate.mockResolvedValueOnce(updated);
    expect(await getTodayPuzzle()).toBe(updated);
    expect(mocks.dailyPuzzleUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { revisionId: "working-revision", published: true } }));
  });

  it("preserves a played day's revision when its access is revoked", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([revision("working-revision")]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce({ id: "today", revisionId: "revoked", published: true, _count: { attempts: 1 } });
    expect(await getTodayPuzzle()).toBeNull();
    expect(mocks.dailyPuzzleUpdate).not.toHaveBeenCalled();
  });

  it("avoids the same song after its arrangement has been replaced", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([
      revision("new-mix", "recent-song"), revision("fresh-mix", "fresh-song"),
      revision("old-mix", "recent-song"),
    ]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleFindMany.mockResolvedValueOnce([recent("recent-song")]);
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 40 } });
    mocks.dailyPuzzleCreate.mockResolvedValueOnce(makePuzzleRow("2026-11-23", 41, "fresh-mix"));

    await getTodayPuzzle();
    expect(mocks.dailyPuzzleCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ revisionId: "fresh-mix" }),
    }));
    expect(mocks.dailyPuzzleFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 1 }));
    expect(mocks.revisionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [expect.any(Object), { selectable: true }] },
    }));
  });

  it("uses the whole song catalogue before repeating, even with more than 15 songs", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce(Array.from({ length: 28 }, (_, i) => revision(`song-${i}`)));
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleFindMany.mockResolvedValueOnce(Array.from({ length: 27 }, (_, i) => recent(`song-${i}`)));
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 60 } });
    mocks.dailyPuzzleCreate.mockResolvedValueOnce(makePuzzleRow("2026-11-23", 61, "song-27"));

    await getTodayPuzzle();
    expect(mocks.dailyPuzzleFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 27 }));
    expect(mocks.dailyPuzzleCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ revisionId: "song-27" }),
    }));
  });

  it("keeps generating daily puzzles with a one-song library", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([revision("only-song")]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 365 } });
    const created = makePuzzleRow("2026-11-23", 366, "only-song");
    mocks.dailyPuzzleCreate.mockResolvedValueOnce(created);
    expect(await getTodayPuzzle()).toBe(created);
    expect(mocks.dailyPuzzleFindMany).not.toHaveBeenCalled();
  });

  it("continues for two years without exhausting or repeating inside the catalogue cycle", async () => {
    const history: Array<{ dateKey: string; revisionId: string }> = [];
    mocks.dailyPuzzleFindFirst.mockResolvedValue(null);
    mocks.dailyPuzzleFindUnique.mockResolvedValue(null);
    mocks.revisionFindMany.mockResolvedValue(Array.from({ length: 28 }, (_, i) => revision(`song-${i}`)));
    mocks.dailyPuzzleFindMany.mockImplementation(async ({ take }: { take: number }) =>
      history.slice(-take).reverse().map((row) => recent(row.revisionId)));
    mocks.dailyPuzzleAggregate.mockImplementation(async () => ({ _max: { puzzleNumber: history.length } }));
    mocks.dailyPuzzleCreate.mockImplementation(async ({ data }: { data: { dateKey: string; puzzleNumber: number; revisionId: string } }) => {
      expect(history.slice(-27).map((row) => row.revisionId)).not.toContain(data.revisionId);
      history.push(data);
      return makePuzzleRow(data.dateKey, data.puzzleNumber, data.revisionId);
    });
    for (let day = 0; day < 730; day++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 10, 23 + day, 18)));
      expect(await getTodayPuzzle()).not.toBeNull();
    }
    expect(new Set(history.map((row) => row.dateKey)).size).toBe(730);
    expect(new Set(history.map((row) => row.revisionId)).size).toBe(28);
  });
});
