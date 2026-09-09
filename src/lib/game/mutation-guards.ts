import type { AttemptStatus } from "@/types/game";

export function mutationPrecondition(input: {
  requestAlreadyApplied: boolean;
  status: AttemptStatus;
  actualVersion: number;
  expectedVersion: number;
}): "APPLY" | "IDEMPOTENT" | "VERSION_CONFLICT" | "TERMINAL" {
  if (input.requestAlreadyApplied) return "IDEMPOTENT";
  if (input.actualVersion !== input.expectedVersion) return "VERSION_CONFLICT";
  if (input.status !== "ACTIVE") return "TERMINAL";
  return "APPLY";
}

export function isSemanticDuplicate(
  priorNormalizedGuesses: readonly string[],
  nextNormalizedGuess: string,
): boolean {
  return priorNormalizedGuesses.includes(nextNormalizedGuess);
}
