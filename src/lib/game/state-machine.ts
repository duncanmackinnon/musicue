import type { AttemptStatus, ScoringRules } from "@/types/game";
import { calculateScore } from "@/lib/game/scoring";

export type AttemptDomainState = {
  status: AttemptStatus;
  version: number;
  revealedCount: number;
  totalStems: number;
  wrongGuesses: number;
  hintPenalties: number[];
  availableHintPenalties: readonly number[];
  score: number;
  rules: ScoringRules;
};

export type AttemptDomainAction =
  | { type: "CORRECT_GUESS" }
  | { type: "WRONG_GUESS" }
  | { type: "REVEAL" }
  | { type: "GIVE_UP" }
  | { type: "HINT" };

export type AttemptTransition =
  | { kind: "APPLIED"; state: AttemptDomainState; revealedStem: boolean }
  | { kind: "TERMINAL"; state: AttemptDomainState }
  | { kind: "NO_HINT"; state: AttemptDomainState };

function withScore(state: AttemptDomainState): AttemptDomainState {
  return {
    ...state,
    score: calculateScore({
      status: state.status,
      revealedCount: state.revealedCount,
      wrongGuesses: state.wrongGuesses,
      hintPenalties: state.hintPenalties,
      rules: state.rules,
    }),
  };
}

export function transitionAttempt(
  current: AttemptDomainState,
  action: AttemptDomainAction,
): AttemptTransition {
  if (current.status !== "ACTIVE") {
    return { kind: "TERMINAL", state: current };
  }

  const next: AttemptDomainState = {
    ...current,
    version: current.version + 1,
    hintPenalties: [...current.hintPenalties],
  };

  if (action.type === "CORRECT_GUESS") {
    next.status = "SOLVED";
    return { kind: "APPLIED", state: withScore(next), revealedStem: false };
  }

  if (action.type === "WRONG_GUESS") {
    next.wrongGuesses += 1;
    if (next.revealedCount >= next.totalStems) {
      next.status = "FAILED";
      return { kind: "APPLIED", state: withScore(next), revealedStem: false };
    }
    next.revealedCount += 1;
    return { kind: "APPLIED", state: withScore(next), revealedStem: true };
  }

  if (action.type === "REVEAL") {
    if (next.revealedCount >= next.totalStems) {
      next.status = "FAILED";
      return { kind: "APPLIED", state: withScore(next), revealedStem: false };
    }
    next.revealedCount += 1;
    return { kind: "APPLIED", state: withScore(next), revealedStem: true };
  }

  if (action.type === "GIVE_UP") {
    next.status = "FAILED";
    return { kind: "APPLIED", state: withScore(next), revealedStem: false };
  }

  const nextPenalty = next.availableHintPenalties[next.hintPenalties.length];
  if (nextPenalty === undefined) {
    return { kind: "NO_HINT", state: current };
  }
  next.hintPenalties.push(nextPenalty);
  return { kind: "APPLIED", state: withScore(next), revealedStem: false };
}
