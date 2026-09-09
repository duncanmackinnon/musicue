import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  revisionFindFirst: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({
    attempt: { findFirst: mocks.findFirst, updateMany: mocks.updateMany },
    arrangementRevision: { findFirst: mocks.revisionFindFirst },
  }),
}));

import { AttemptServiceError, loadOwnedAttempt } from "@/lib/server/attempts";

describe("attempt ownership and expiry", () => {
  beforeEach(() => {
    vi.useRealTimers();
    mocks.findFirst.mockReset();
    mocks.updateMany.mockReset();
    mocks.revisionFindFirst.mockReset();
    mocks.revisionFindFirst.mockResolvedValue({ id: "accessible-revision" });
  });

  it("queries by both attempt and anonymous session", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "attempt-1",
      sessionId: "owner",
      revisionId: "revision-1",
      mode: "PRACTICE",
      status: "ACTIVE",
      dailyPuzzle: null,
      revision: { arrangement: { status: "PUBLISHED" } },
    });
    await expect(loadOwnedAttempt("attempt-1", "owner")).resolves.toMatchObject({ id: "attempt-1" });
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "attempt-1", sessionId: "owner" },
    }));
  });

  it("does not reveal whether another session owns an attempt", async () => {
    mocks.findFirst.mockResolvedValue(null);
    await expect(loadOwnedAttempt("attempt-1", "attacker")).rejects.toEqual(
      expect.objectContaining<Partial<AttemptServiceError>>({ code: "NOT_FOUND" }),
    );
  });

  it("atomically fails an active published daily after canonical rollover", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-05T00:01:00Z"));
    process.env.PUZZLE_TIME_ZONE = "UTC";
    mocks.findFirst
      .mockResolvedValueOnce({
        id: "attempt-old",
        sessionId: "owner",
        revisionId: "revision-old",
        mode: "DAILY",
        status: "ACTIVE",
        version: 3,
        score: 825,
        dailyPuzzle: { dateKey: "2026-08-04", published: true },
        revision: { arrangement: { status: "PUBLISHED" } },
      })
      .mockResolvedValueOnce({
        id: "attempt-old",
        sessionId: "owner",
        revisionId: "revision-old",
        mode: "DAILY",
        status: "FAILED",
        version: 4,
        score: 0,
        dailyPuzzle: { dateKey: "2026-08-04", published: true },
        revision: { arrangement: { status: "PUBLISHED" } },
      });
    mocks.updateMany.mockResolvedValue({ count: 1 });

    await expect(loadOwnedAttempt("attempt-old", "owner")).resolves.toMatchObject({
      status: "FAILED",
      score: 0,
      version: 4,
    });
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "attempt-old", status: "ACTIVE" }),
      data: expect.objectContaining({ status: "FAILED", score: 0, version: { increment: 1 } }),
    }));
  });

  it("atomically fails but conceals an active attempt when its revision no longer passes the player access gate", async () => {
    const active = {
      id: "attempt-unqualified",
      sessionId: "owner",
      revisionId: "revision-old",
      mode: "PRACTICE",
      status: "ACTIVE",
      version: 2,
      score: 875,
      dailyPuzzle: null,
      revision: { arrangement: { status: "PUBLISHED", song: { id: "song-old" } } },
    };
    mocks.findFirst.mockResolvedValueOnce(active);
    mocks.revisionFindFirst.mockResolvedValue(null);
    mocks.updateMany.mockResolvedValue({ count: 1 });

    await expect(loadOwnedAttempt(active.id, active.sessionId)).rejects.toEqual(
      expect.objectContaining<Partial<AttemptServiceError>>({ code: "NOT_FOUND" }),
    );
    expect(mocks.revisionFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "revision-old", AND: expect.any(Array) }),
    }));
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: active.id,
        sessionId: active.sessionId,
        status: "ACTIVE",
        version: active.version,
      }),
      data: expect.objectContaining({ status: "FAILED", score: 0, version: { increment: 1 } }),
    }));
    expect(mocks.findFirst).toHaveBeenCalledTimes(1);
  });

  it("conceals a terminal attempt when its revision no longer passes the player access gate", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "attempt-terminal-private",
      sessionId: "owner",
      revisionId: "revision-private",
      mode: "PRACTICE",
      status: "SOLVED",
      version: 5,
      dailyPuzzle: null,
      revision: { arrangement: { status: "PUBLISHED" } },
    });
    mocks.revisionFindFirst.mockResolvedValue(null);

    await expect(loadOwnedAttempt("attempt-terminal-private", "owner")).rejects.toEqual(
      expect.objectContaining<Partial<AttemptServiceError>>({ code: "NOT_FOUND" }),
    );
    expect(mocks.revisionFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "revision-private", AND: expect.any(Array) }),
    }));
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
