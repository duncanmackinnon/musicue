import { afterEach, describe, expect, it, vi } from "vitest";

import type { AttemptSnapshot } from "@/types/game";
import {
  finishPartyAttempt,
  restorePartyAttempt,
  revealPartyAttempt,
} from "./protected-attempt";

function snapshot(overrides: Partial<AttemptSnapshot> = {}): AttemptSnapshot {
  return {
    id: "party-attempt-1",
    mode: "PARTY",
    status: "ACTIVE",
    version: 1,
    puzzle: {
      puzzleKey: "opaque-party-puzzle",
      puzzleNumber: 0,
      dateKey: "2026-08-05",
      nextRolloverAt: "2026-08-06T00:00:00.000Z",
      durationSeconds: 24,
      slots: [
        { slot: 1, instrument: "piano", label: "Piano" },
        { slot: 2, instrument: "bass", label: "Bass" },
      ],
      scoring: {
        base: 1_000,
        extraStemPenalty: 125,
        wrongGuessPenalty: 50,
        defaultHintPenalty: 75,
        minimumSolvedScore: 100,
      },
    },
    revealedCount: 1,
    score: 1_000,
    guesses: [],
    hints: [],
    media: [],
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("protected party attempts", () => {
  it("restores through the ownership-checked endpoint without caching", async () => {
    const restored = snapshot({ version: 4, revealedCount: 2, score: 875 });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(restored));
    vi.stubGlobal("fetch", fetchMock);

    await expect(restorePartyAttempt(restored.id)).resolves.toEqual(restored);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/attempts/${restored.id}`,
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      }),
    );
  });

  it("retries a reveal with the authoritative version from a stale-tab conflict", async () => {
    const authoritative = snapshot({ version: 2, revealedCount: 2, score: 875 });
    const revealed = snapshot({ version: 3, revealedCount: 3, score: 750 });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ snapshot: authoritative }, 409))
      .mockResolvedValueOnce(jsonResponse(revealed));
    vi.stubGlobal("fetch", fetchMock);

    await expect(revealPartyAttempt(snapshot(), false)).resolves.toEqual(revealed);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { expectedVersion: number };
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { expectedVersion: number };
    expect([firstBody.expectedVersion, secondBody.expectedVersion]).toEqual([1, 2]);
  });

  it("adopts terminal metadata from a conflict without mutating again", async () => {
    const terminal = snapshot({
      status: "FAILED",
      version: 2,
      score: 0,
      result: {
        answer: { title: "Protected title", artist: "Protected artist", genre: "Classical" },
        score: 0,
        stemsRevealed: 1,
        wrongGuesses: 0,
        hintsUsed: 0,
        streak: 0,
        shareText: "",
      },
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ snapshot: terminal }, 409));
    vi.stubGlobal("fetch", fetchMock);

    await expect(finishPartyAttempt(snapshot())).resolves.toEqual(terminal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
