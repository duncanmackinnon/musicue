import { describe, expect, it } from "vitest";
import { transitionAttempt, type AttemptDomainState } from "@/lib/game/state-machine";

function active(overrides: Partial<AttemptDomainState> = {}): AttemptDomainState {
  return {
    status: "ACTIVE",
    version: 0,
    revealedCount: 1,
    totalStems: 4,
    wrongGuesses: 0,
    hintPenalties: [],
    availableHintPenalties: [75, 50],
    score: 1000,
    rules: {
      base: 1000,
      extraStemPenalty: 125,
      wrongGuessPenalty: 50,
      defaultHintPenalty: 75,
      minimumSolvedScore: 100,
    },
    ...overrides,
  };
}

describe("attempt state machine", () => {
  it("charges a wrong guess and its automatic reveal", () => {
    const result = transitionAttempt(active(), { type: "WRONG_GUESS" });
    expect(result.state).toMatchObject({
      status: "ACTIVE",
      version: 1,
      revealedCount: 2,
      wrongGuesses: 1,
      score: 825,
    });
  });

  it("fails a wrong guess or reveal on the final layer", () => {
    expect(transitionAttempt(active({ revealedCount: 4 }), { type: "WRONG_GUESS" }).state.score).toBe(0);
    expect(transitionAttempt(active({ revealedCount: 4 }), { type: "REVEAL" }).state.status).toBe("FAILED");
  });

  it("gives up immediately without charging another reveal", () => {
    const result = transitionAttempt(active({ version: 7, revealedCount: 2, score: 875 }), { type: "GIVE_UP" });
    expect(result.state).toMatchObject({
      status: "FAILED",
      version: 8,
      revealedCount: 2,
      score: 0,
    });
  });

  it("applies configured hint penalties without revealing a layer", () => {
    const first = transitionAttempt(active(), { type: "HINT" }).state;
    expect(first).toMatchObject({ revealedCount: 1, score: 925, hintPenalties: [75] });
    const second = transitionAttempt(first, { type: "HINT" }).state;
    expect(second).toMatchObject({ score: 875, hintPenalties: [75, 50] });
  });

  it("clamps solved scores to the minimum", () => {
    const result = transitionAttempt(active({
      revealedCount: 4,
      wrongGuesses: 20,
      hintPenalties: [500],
    }), { type: "CORRECT_GUESS" });
    expect(result.state).toMatchObject({ status: "SOLVED", score: 100 });
  });
});
