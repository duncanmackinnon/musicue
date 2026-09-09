import type { AttemptStatus, ScoringRules } from "@/types/game";

export type ScoreInput = {
  status: AttemptStatus;
  revealedCount: number;
  wrongGuesses: number;
  hintPenalties: readonly number[];
  rules: ScoringRules;
};

export function calculateScore(input: ScoreInput): number {
  if (input.status === "FAILED") return 0;

  const raw =
    input.rules.base -
    Math.max(0, input.revealedCount - 1) * input.rules.extraStemPenalty -
    Math.max(0, input.wrongGuesses) * input.rules.wrongGuessPenalty -
    input.hintPenalties.reduce((sum, penalty) => sum + Math.max(0, penalty), 0);

  if (input.status === "SOLVED") {
    return Math.max(input.rules.minimumSolvedScore, raw);
  }

  return Math.max(0, raw);
}
