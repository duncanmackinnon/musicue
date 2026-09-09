"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { recordCompletedAttempt } from "@/hooks/use-player-statistics";
import type { AttemptSnapshot, PublicPuzzle } from "@/types/game";

export type AttemptSource = { kind: "daily" } | { kind: "attempt"; attemptId: string };
export type GuessInput = { text: string; candidateToken?: string };

type ApiErrorPayload = {
  error?: { code?: string; message?: string };
  snapshot?: AttemptSnapshot;
};

function requestId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function readResponse<T>(response: Response): Promise<T> {
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errorPayload = (payload ?? {}) as ApiErrorPayload;
    const error = new Error(errorPayload.error?.message ?? "The stage could not be updated. Please try again.");
    Object.assign(error, { status: response.status, payload: errorPayload });
    throw error;
  }
  return payload as T;
}

export function useAttempt(source: AttemptSource) {
  const attemptId = source.kind === "attempt" ? source.attemptId : null;
  const [puzzle, setPuzzle] = useState<PublicPuzzle | null>(null);
  const [snapshot, setSnapshot] = useState<AttemptSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<"guess" | "reveal" | "hint" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("Loading the stage");
  const snapshotRef = useRef<AttemptSnapshot | null>(null);

  const applySnapshot = useCallback((next: AttemptSnapshot, announce?: string) => {
    const current = snapshotRef.current;
    if (current?.id === next.id && current.version > next.version) return false;
    snapshotRef.current = next;
    setSnapshot(next);
    setPuzzle(next.puzzle);
    if (announce) setAnnouncement(announce);
    return true;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (source.kind === "daily") {
        const puzzleResponse = await fetch("/api/puzzles/today", { cache: "no-store", credentials: "same-origin" });
        const publicPuzzle = await readResponse<PublicPuzzle>(puzzleResponse);
        setPuzzle(publicPuzzle);
        const attemptResponse = await fetch("/api/attempts/daily", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId: requestId() }),
        });
        applySnapshot(await readResponse<AttemptSnapshot>(attemptResponse), "Today’s mix is ready");
      } else {
        if (!attemptId) throw new Error("This practice link is incomplete.");
        const attemptResponse = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
          cache: "no-store",
          credentials: "same-origin",
        });
        applySnapshot(await readResponse<AttemptSnapshot>(attemptResponse), "Practice mix restored");
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "The stage is quiet right now. Please try again.");
      setAnnouncement("The mix could not be loaded");
    } finally {
      setLoading(false);
    }
  }, [applySnapshot, attemptId, source.kind]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (snapshot && snapshot.status !== "ACTIVE") void recordCompletedAttempt(snapshot);
  }, [snapshot]);

  useEffect(() => {
    if (!snapshot?.id || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(`musicue-attempt-${snapshot.id}`);
    channel.onmessage = (event: MessageEvent<{ version?: number }>) => {
      const incomingVersion = event.data?.version;
      if (typeof incomingVersion === "number" && incomingVersion > (snapshotRef.current?.version ?? -1)) {
        void fetch(`/api/attempts/${encodeURIComponent(snapshot.id)}`, { cache: "no-store", credentials: "same-origin" })
          .then(readResponse<AttemptSnapshot>)
          .then((next) => applySnapshot(next, "Game state updated from another tab"))
          .catch(() => undefined);
      }
    };
    return () => channel.close();
  }, [applySnapshot, snapshot?.id]);

  const mutate = useCallback(
    async (action: "guess" | "reveal" | "hint", data: Record<string, unknown> = {}) => {
      const current = snapshotRef.current;
      if (!current || current.status !== "ACTIVE") return null;
      setBusyAction(action);
      setError(null);
      try {
        const response = await fetch(`/api/attempts/${encodeURIComponent(current.id)}/${action}`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId: requestId(), expectedVersion: current.version, ...data }),
        });
        const next = await readResponse<AttemptSnapshot>(response);
        const previousRevealed = current.revealedCount;
        const previousGuesses = current.guesses.length;
        let message = "Stage updated";
        if (next.status === "SOLVED") message = `Correct. Score ${next.score}`;
        else if (next.status === "FAILED") message = "The final cue has played. Answer revealed";
        else if (next.revealedCount > previousRevealed) message = `${next.puzzle.slots[next.revealedCount - 1]?.label ?? "New layer"} is now live`;
        else if (next.guesses.length > previousGuesses) message = "Not this one. Keep listening";
        else if (next.hints.length > current.hints.length) message = "A new hint is available";
        applySnapshot(next, message);
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel(`musicue-attempt-${next.id}`);
          channel.postMessage({ version: next.version });
          channel.close();
        }
        return next;
      } catch (mutationError) {
        const typed = mutationError as Error & { status?: number; payload?: ApiErrorPayload };
        if (
          typed.status === 409 &&
          typed.payload?.error?.code === "VERSION_CONFLICT" &&
          typed.payload.snapshot
        ) {
          applySnapshot(typed.payload.snapshot, "This game changed in another tab. You’re back in sync");
          return typed.payload.snapshot;
        }
        setError(typed.message);
        setAnnouncement(typed.message);
        return null;
      } finally {
        setBusyAction(null);
      }
    },
    [applySnapshot],
  );

  const submitGuess = useCallback(
    (guess: GuessInput) =>
      mutate("guess", {
        text: guess.text,
        ...(guess.candidateToken ? { candidateToken: guess.candidateToken } : {}),
      }),
    [mutate],
  );

  const reveal = useCallback((giveUp = false) => mutate("reveal", giveUp ? { giveUp: true } : {}), [mutate]);
  const hint = useCallback(() => mutate("hint"), [mutate]);

  return {
    puzzle,
    snapshot,
    loading,
    busyAction,
    error,
    announcement,
    reload: load,
    submitGuess,
    reveal,
    hint,
  };
}
