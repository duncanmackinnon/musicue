import { afterEach, describe, expect, it } from "vitest";

import type { AttemptSnapshot } from "@/types/game";
import { loadCompletedGames, recordCompletedAttempt, tagAttemptWithPack } from "./use-player-statistics";

const completedAttempt: AttemptSnapshot = {
  id: "attempt-1",
  mode: "DAILY",
  status: "SOLVED",
  version: 3,
  revealedCount: 2,
  score: 825,
  guesses: [],
  hints: [],
  media: [],
  puzzle: {
    puzzleKey: "opaque",
    puzzleNumber: 42,
    dateKey: "2026-08-05",
    nextRolloverAt: "2026-08-06T00:00:00.000Z",
    durationSeconds: 24,
    slots: [
      { slot: 1, instrument: "drums", label: "Drums" },
      { slot: 2, instrument: "bass", label: "Bass" },
    ],
    scoring: {
      base: 1000,
      extraStemPenalty: 125,
      wrongGuessPenalty: 50,
      defaultHintPenalty: 75,
      minimumSolvedScore: 100,
    },
  },
  result: {
    answer: { title: "Demo", artist: "MusiCue", genre: "Classical", releaseYear: 1824 },
    score: 825,
    stemsRevealed: 2,
    wrongGuesses: 1,
    hintsUsed: 0,
    streak: 4,
    shareText: "MusiCue Daily #42\n825 / 1000",
  },
};

afterEach(() => window.localStorage.clear());

describe("local player statistics", () => {
  it("records one safe completion per attempt", async () => {
    tagAttemptWithPack("attempt-1", "demo-classics");
    await recordCompletedAttempt(completedAttempt);
    await recordCompletedAttempt(completedAttempt);
    const games = await loadCompletedGames();

    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({
      attemptId: "attempt-1",
      solved: true,
      score: 825,
      genre: "Classical",
      decade: 1820,
      packSlug: "demo-classics",
    });
    expect(JSON.stringify(games[0])).not.toContain("Demo");
  });

  it("ignores active attempts", async () => {
    await recordCompletedAttempt({ ...completedAttempt, status: "ACTIVE", result: undefined });
    expect(await loadCompletedGames()).toEqual([]);
  });
});
