import type { AttemptSnapshot } from "@/types/game";

type AttemptEnvelope = {
  snapshot?: unknown;
  attempt?: unknown;
  error?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAttemptSnapshot(value: unknown): value is AttemptSnapshot {
  if (!isRecord(value) || !isRecord(value.puzzle)) return false;
  return (
    typeof value.id === "string" &&
    value.mode === "PARTY" &&
    (value.status === "ACTIVE" || value.status === "SOLVED" || value.status === "FAILED") &&
    typeof value.version === "number" &&
    typeof value.revealedCount === "number" &&
    typeof value.score === "number" &&
    Array.isArray(value.media) &&
    Array.isArray(value.puzzle.slots)
  );
}

export function attemptFromApiPayload(payload: unknown): AttemptSnapshot | undefined {
  if (isAttemptSnapshot(payload)) return payload;
  if (!isRecord(payload)) return undefined;
  const envelope = payload as AttemptEnvelope;
  if (isAttemptSnapshot(envelope.snapshot)) return envelope.snapshot;
  return isAttemptSnapshot(envelope.attempt) ? envelope.attempt : undefined;
}

function apiErrorMessage(payload: unknown, fallback: string) {
  if (!isRecord(payload)) return fallback;
  const error = payload.error;
  if (typeof error === "string") return error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return fallback;
}

async function responsePayload(response: Response) {
  return response.json().catch(() => undefined) as Promise<unknown>;
}

/**
 * Restores only through the ownership-checked attempt endpoint. The returned
 * active snapshot contains fresh grants for revealed stems and no answer data.
 */
export async function restorePartyAttempt(
  attemptId: string,
  signal?: AbortSignal,
): Promise<AttemptSnapshot> {
  const response = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  const payload = await responsePayload(response);
  const snapshot = attemptFromApiPayload(payload);
  if (!response.ok || !snapshot || snapshot.id !== attemptId) {
    throw new Error(apiErrorMessage(payload, "The protected round could not be restored."));
  }
  return snapshot;
}

/**
 * Applies a reveal against the authoritative version. A version conflict is
 * retried with the returned snapshot; a terminal conflict is adopted without
 * another mutation. This keeps refreshes and stale tabs idempotent for the host.
 */
export async function revealPartyAttempt(
  initial: AttemptSnapshot,
  giveUp: boolean,
): Promise<AttemptSnapshot> {
  let current = initial;

  for (let attemptNumber = 0; attemptNumber < 3; attemptNumber += 1) {
    if (current.status !== "ACTIVE") return current;

    const response = await fetch(
      `/api/attempts/${encodeURIComponent(current.id)}/reveal`,
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          expectedVersion: current.version,
          giveUp,
        }),
      },
    );
    const payload = await responsePayload(response);
    const snapshot = attemptFromApiPayload(payload);

    if (response.ok && snapshot) return snapshot;
    if (response.status === 409 && snapshot) {
      current = snapshot;
      if (current.status !== "ACTIVE") return current;
      continue;
    }

    throw new Error(
      apiErrorMessage(
        payload,
        giveUp
          ? "The protected answer could not be revealed."
          : "The next layer could not be revealed.",
      ),
    );
  }

  throw new Error("The protected round changed in another tab. Try again.");
}

export async function finishPartyAttempt(
  snapshot: AttemptSnapshot,
): Promise<AttemptSnapshot> {
  const terminal = await revealPartyAttempt(snapshot, true);
  if (terminal.status === "ACTIVE" || !terminal.result) {
    throw new Error("The protected answer is not available yet.");
  }
  return terminal;
}
