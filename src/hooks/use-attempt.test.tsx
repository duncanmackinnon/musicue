import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AttemptSnapshot, PublicPuzzle } from "@/types/game";
import { useAttempt } from "./use-attempt";

const puzzle: PublicPuzzle = {
  puzzleKey: "opaque-daily",
  puzzleNumber: 1,
  dateKey: "2026-08-05",
  nextRolloverAt: "2026-08-06T00:00:00.000Z",
  durationSeconds: 24,
  slots: [{ slot: 1, instrument: "piano", label: "Piano" }],
  scoring: {
    base: 1000,
    extraStemPenalty: 125,
    wrongGuessPenalty: 50,
    defaultHintPenalty: 75,
    minimumSolvedScore: 100,
  },
};

const activeSnapshot: AttemptSnapshot = {
  id: "attempt-1",
  mode: "DAILY",
  status: "ACTIVE",
  version: 1,
  puzzle,
  revealedCount: 1,
  score: 1000,
  guesses: [],
  hints: [],
  media: [],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockDailyLoad(mutationResponse: Response) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(jsonResponse(puzzle))
    .mockResolvedValueOnce(jsonResponse(activeSnapshot))
    .mockResolvedValueOnce(mutationResponse);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAttempt conflict handling", () => {
  it("surfaces duplicate-guess conflicts and keeps the current attempt", async () => {
    mockDailyLoad(
      jsonResponse(
        {
          error: { code: "DUPLICATE_GUESS", message: "You already tried that answer." },
          snapshot: activeSnapshot,
        },
        409,
      ),
    );
    const { result } = renderHook(() => useAttempt({ kind: "daily" }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let mutationResult: AttemptSnapshot | null = activeSnapshot;
    await act(async () => {
      mutationResult = await result.current.submitGuess({ text: "Same answer" });
    });

    expect(mutationResult).toBeNull();
    expect(result.current.error).toBe("You already tried that answer.");
    expect(result.current.snapshot).toEqual(activeSnapshot);
  });

  it("still adopts the authoritative snapshot for a version conflict", async () => {
    const authoritative = { ...activeSnapshot, version: 2, score: 875 };
    mockDailyLoad(
      jsonResponse(
        {
          error: { code: "VERSION_CONFLICT", message: "This attempt changed in another tab." },
          snapshot: authoritative,
        },
        409,
      ),
    );
    const { result } = renderHook(() => useAttempt({ kind: "daily" }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let mutationResult: AttemptSnapshot | null = null;
    await act(async () => {
      mutationResult = await result.current.hint();
    });

    expect(mutationResult).toEqual(authoritative);
    expect(result.current.error).toBeNull();
    expect(result.current.snapshot).toEqual(authoritative);
    expect(result.current.announcement).toMatch(/back in sync/i);
  });
});
