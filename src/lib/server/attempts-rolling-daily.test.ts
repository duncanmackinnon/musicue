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
      { id: "rev-recent-1" },
      { id: "rev-recent-2" },
      { id: "rev-fresh" },
    ]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleFindMany.mockResolvedValueOnce([
      { revisionId: "rev-recent-1" },
      { revisionId: "rev-recent-2" },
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
    mocks.revisionFindMany.mockResolvedValueOnce([{ id: "rev-fresh" }]);
    mocks.dailyPuzzleFindUnique.mockResolvedValueOnce(null);
    mocks.dailyPuzzleAggregate.mockResolvedValueOnce({ _max: { puzzleNumber: 28 } });
    mocks.dailyPuzzleCreate.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    const puzzle = await getTodayPuzzle();
    expect(puzzle).toBe(winner);
  });

  it("publishes an unpublished zero-attempt row scheduled for today", async () => {
    mocks.dailyPuzzleFindFirst.mockResolvedValueOnce(null);
    mocks.revisionFindMany.mockResolvedValueOnce([{ id: "rev-a" }, { id: "rev-b" }]);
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
});
