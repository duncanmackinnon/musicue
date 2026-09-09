"use client";

import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  LockKeyhole,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { WebAudioBackend } from "@/lib/audio";
import {
  initialPartyState,
  LocalPartyTransport,
  rankedTeams,
  type PartyAction,
} from "@/lib/party";
import {
  attemptFromApiPayload,
  finishPartyAttempt,
  restorePartyAttempt,
  revealPartyAttempt,
} from "@/lib/party/protected-attempt";
import type { AttemptSnapshot } from "@/types/game";

type RoundResponse = {
  attempt?: AttemptSnapshot;
  snapshot?: AttemptSnapshot;
  attemptId?: string;
  id?: string;
  maxStems?: number;
};

function displayPackName(packKey: string) {
  if (packKey === "all-published") return "All songs";
  if (packKey === "private-library") return "Song Library";
  return packKey.replaceAll("-", " ");
}

export function PartyConsole({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [transport] = useState(() => new LocalPartyTransport());
  const audioRef = useRef<WebAudioBackend | null>(null);
  const attemptRef = useRef<AttemptSnapshot | undefined>(undefined);
  const [attempt, setAttempt] = useState<AttemptSnapshot>();
  const [audioStatus, setAudioStatus] = useState("IDLE");
  const [busy, setBusy] = useState(false);
  const [restoreNonce, setRestoreNonce] = useState(0);
  const [error, setError] = useState<string>();
  const subscribe = useCallback(
    (listener: () => void) => transport.subscribe(listener),
    [transport],
  );
  const getSnapshot = useCallback(() => transport.snapshot(), [transport]);
  const state = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => initialPartyState,
  );

  const dispatch = useCallback((action: PartyAction) => {
    transport.dispatch(action);
  }, [transport]);

  const syncAttempt = useCallback((next: AttemptSnapshot, announceReveal = false) => {
    const current = attemptRef.current;
    if (current?.id === next.id && current.version > next.version) return;
    attemptRef.current = next;
    setAttempt(next);
    dispatch({
      type: "SYNC_ATTEMPT",
      payload: {
        attemptId: next.id,
        revealedCount: next.revealedCount,
        maxStems: next.puzzle.slots.length,
        availablePoints: next.score,
        announceReveal,
      },
    });
  }, [dispatch]);

  useEffect(() => {
    const audio = new WebAudioBackend();
    audioRef.current = audio;
    const unsubscribe = audio.subscribe((next) => setAudioStatus(next.status));
    return () => {
      unsubscribe();
      void audio.dispose();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !attempt) return;
    const loaded = new Set(audio.getState().loadedSlots);
    const grants = [...attempt.media].sort((left, right) => left.slot - right.slot);
    void (async () => {
      for (const grant of grants) {
        if (loaded.has(grant.slot)) continue;
        const current = audio.getState();
        const ok = current.loadedSlots.length === 0
          ? await audio.loadInitialStem(grant.slot, grant.url)
          : await audio.revealStem(grant.slot, grant.url);
        if (!ok) {
          setError("A new audio layer failed to load. The previous mix is still playable.");
          break;
        }
        loaded.add(grant.slot);
      }
    })();
  }, [attempt]);

  const protectedAttemptId = state.currentRound?.attemptId;
  const protectedPhase = state.phase;
  useEffect(() => {
    if (
      !protectedAttemptId ||
      (protectedPhase !== "ROUND_ACTIVE" && protectedPhase !== "ROUND_SCORED")
    ) {
      return;
    }
    const current = attemptRef.current;
    if (
      current?.id === protectedAttemptId &&
      (protectedPhase === "ROUND_ACTIVE" || current.status !== "ACTIVE")
    ) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      let restored = await restorePartyAttempt(protectedAttemptId, controller.signal);
      // A crash between local scoring and the server give-up from an older build
      // can leave these two stores out of sync. The local scored phase is enough
      // evidence to complete the already-finished protected round.
      if (protectedPhase === "ROUND_SCORED" && restored.status === "ACTIVE") {
        restored = await finishPartyAttempt(restored);
      }
      if (!cancelled) syncAttempt(restored);
    })().catch((reason: unknown) => {
      if (cancelled || (reason instanceof DOMException && reason.name === "AbortError")) return;
      setError(reason instanceof Error ? reason.message : "The protected round could not be restored.");
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [protectedAttemptId, protectedPhase, restoreNonce, syncAttempt]);

  const requestRound = useCallback(async (replace = false) => {
    const response = await fetch(`/api/party/session/${encodeURIComponent(sessionId)}/round`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        roundIndex: state.rounds.length,
        replace,
        previousAttemptId: replace ? state.currentRound?.attemptId : undefined,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as RoundResponse;
    if (!response.ok) {
      const detail = payload as RoundResponse & { error?: string };
      throw new Error(detail.error ?? "The protected round could not be started.");
    }
    const nextAttempt = attemptFromApiPayload(payload);
    const attemptId = nextAttempt?.id ?? payload.attemptId ?? payload.id;
    if (!attemptId) throw new Error("The round service returned an invalid attempt.");
    const maxStems = nextAttempt?.puzzle.slots.length ?? payload.maxStems ?? 6;
    return { nextAttempt, attemptId, maxStems };
  }, [sessionId, state.currentRound?.attemptId, state.rounds.length]);

  async function startRound() {
    setBusy(true);
    setError(undefined);
    try {
      const round = await requestRound();
      attemptRef.current = round.nextAttempt;
      setAttempt(round.nextAttempt);
      dispatch({
        type: "START_ROUND",
        payload: {
          attemptId: round.attemptId,
          maxStems: round.maxStems,
          availablePoints: round.nextAttempt?.score ?? 1_000,
        },
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not start the round.");
    } finally {
      setBusy(false);
    }
  }

  async function currentProtectedAttempt() {
    const attemptId = state.currentRound?.attemptId;
    if (!attemptId) throw new Error("This round has no protected attempt.");
    if (attempt?.id === attemptId) return attempt;
    const restored = await restorePartyAttempt(attemptId);
    syncAttempt(restored);
    return restored;
  }

  async function revealLayer() {
    if (!state.currentRound?.attemptId) return;
    setBusy(true);
    setError(undefined);
    try {
      const current = await currentProtectedAttempt();
      const giveUp = current.revealedCount >= current.puzzle.slots.length;
      const next = await revealPartyAttempt(current, giveUp);
      syncAttempt(next, next.status === "ACTIVE");
      if (next.status !== "ACTIVE") dispatch({ type: "SKIP_ROUND" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reveal the next layer.");
    } finally {
      setBusy(false);
    }
  }

  async function finishProtectedAttempt() {
    const current = await currentProtectedAttempt();
    const next = await finishPartyAttempt(current);
    syncAttempt(next);
    return next;
  }

  async function awardRound(teamId: string, points: number) {
    setBusy(true);
    setError(undefined);
    try {
      await finishProtectedAttempt();
      dispatch({ type: "AWARD", payload: { teamId, points } });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The round could not be scored.");
    } finally {
      setBusy(false);
    }
  }

  async function skipRound() {
    setBusy(true);
    setError(undefined);
    try {
      await finishProtectedAttempt();
      dispatch({ type: "SKIP_ROUND" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The round could not be skipped.");
    } finally {
      setBusy(false);
    }
  }

  async function replacePuzzle() {
    setBusy(true);
    setError(undefined);
    try {
      const round = await requestRound(true);
      await audioRef.current?.dispose();
      const replacementAudio = new WebAudioBackend();
      audioRef.current = replacementAudio;
      replacementAudio.subscribe((next) => setAudioStatus(next.status));
      attemptRef.current = round.nextAttempt;
      setAttempt(round.nextAttempt);
      dispatch({
        type: "REPLACE_PUZZLE",
        payload: { attemptId: round.attemptId, maxStems: round.maxStems },
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not replace the puzzle.");
    } finally {
      setBusy(false);
    }
  }

  function resetParty() {
    if (!window.confirm("Clear this party, its scores, and its local event log?")) return;
    dispatch({ type: "RESET" });
    router.push("/party");
  }

  if (!state.id || state.id !== sessionId || state.teams.length < 2) {
    return (
      <div className="mx-auto grid min-h-[65dvh] w-full max-w-lg place-items-center py-10 text-center">
        <section className="border-y border-border py-8">
          <AlertTriangle
            aria-hidden="true"
            className="mx-auto size-7 text-score"
          />
          <h1 className="mt-4 font-display text-2xl font-semibold">
            This party is not on this device
          </h1>
          <p className="mt-2 leading-7 text-muted">
            Local parties restore only in the browser that created them.
          </p>
          <Button asChild className="mt-6">
            <Link href="/party">Set up a party</Link>
          </Button>
        </section>
      </div>
    );
  }

  const ranking = rankedTeams(state.teams);
  const round = state.currentRound;
  const buzzedTeam = round?.buzzedTeamId
    ? state.teams.find((team) => team.id === round.buzzedTeamId)
    : undefined;
  const needsProtectedAttempt = Boolean(
    round?.attemptId &&
    (state.phase === "ROUND_ACTIVE" || state.phase === "ROUND_SCORED"),
  );
  const protectedAttemptReady = Boolean(
    round?.attemptId && attempt?.id === round.attemptId,
  );
  const restoringAttempt =
    needsProtectedAttempt && !protectedAttemptReady && !error;
  const latestEvent = state.eventLog.at(-1);

  return (
    <div className="mx-auto w-full max-w-4xl pb-[calc(2rem+env(safe-area-inset-bottom))] pt-5 sm:pt-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <p className="text-sm text-muted">
            Party · {displayPackName(state.packKey)}
          </p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-[-0.04em]">
            {state.phase === "COMPLETE"
              ? "Final scores"
              : "Round " +
                Math.min(state.rounds.length + 1, state.targetRounds) +
                " of " +
                state.targetRounds}
          </h1>
        </div>
        <Button type="button" variant="ghost" onClick={resetParty}>
          <RotateCcw aria-hidden="true" className="size-4" />
          New party
        </Button>
      </header>

      {error ? (
        <p role="alert" className="mt-5 text-sm text-danger-foreground">
          {error}
        </p>
      ) : null}

      {needsProtectedAttempt && restoringAttempt ? (
        <p
          role="status"
          className="mt-5 border-y border-border py-3 text-sm text-muted"
        >
          Restoring protected round…
        </p>
      ) : null}

      {needsProtectedAttempt && !restoringAttempt && !protectedAttemptReady ? (
        <Button
          type="button"
          variant="outline"
          className="mt-5"
          onClick={() => {
            setError(undefined);
            setRestoreNonce((value) => value + 1);
          }}
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          Retry protected round
        </Button>
      ) : null}

      {state.phase !== "LEADERBOARD" && state.phase !== "COMPLETE" ? (
        <section className="mt-6" aria-labelledby="scoreboard-heading">
          <h2
            id="scoreboard-heading"
            className="text-xs font-bold uppercase tracking-[0.14em] text-muted"
          >
            Scoreboard
          </h2>
          <ol className="mt-2 flex gap-6 overflow-x-auto border-y border-border py-3">
            {ranking.map((team, index) => (
              <li
                key={team.id}
                className="flex min-w-[8rem] items-baseline justify-between gap-4"
              >
                <span className="min-w-0 truncate text-sm">
                  <span className="mr-2 text-muted">{index + 1}</span>
                  {team.name}
                </span>
                <span className="font-bold tabular-nums text-score">
                  {team.score}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section aria-label="Round stage" className="mt-8">
        {state.phase === "SETUP" ? (
          <div className="mx-auto max-w-md py-10 text-center">
            <h2 className="font-display text-2xl font-semibold">
              Ready for the next song?
            </h2>
            <p className="mt-2 leading-7 text-muted">
              Play the cue, then let teams buzz when they know it.
            </p>
            <Button
              type="button"
              size="lg"
              className="mt-6"
              disabled={busy}
              onClick={startRound}
            >
              <Play aria-hidden="true" className="size-5 fill-current" />
              {busy ? "Preparing…" : "Start round " + (state.rounds.length + 1)}
            </Button>
          </div>
        ) : null}

        {state.phase === "ROUND_ACTIVE" && round ? (
          <div className="mx-auto max-w-2xl">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-bold text-muted">Available score</p>
                <p
                  aria-live="polite"
                  className="mt-1 font-display text-4xl font-semibold tabular-nums text-score"
                >
                  {round.availablePoints}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="icon"
                  className="rounded-full"
                  disabled={restoringAttempt || !protectedAttemptReady}
                  onClick={() =>
                    audioStatus === "PLAYING"
                      ? audioRef.current?.pause()
                      : void audioRef.current?.play()
                  }
                  aria-label={
                    audioStatus === "PLAYING"
                      ? "Pause arrangement"
                      : "Play arrangement"
                  }
                >
                  {audioStatus === "PLAYING" ? (
                    <Pause
                      aria-hidden="true"
                      className="size-5 fill-current"
                    />
                  ) : (
                    <Play
                      aria-hidden="true"
                      className="ml-0.5 size-5 fill-current"
                    />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={restoringAttempt || !protectedAttemptReady}
                  onClick={() => void audioRef.current?.replay()}
                  aria-label="Replay from the beginning"
                >
                  <RefreshCw aria-hidden="true" className="size-4" />
                </Button>
              </div>
            </div>

            <div className="mt-5">
              <p className="text-sm text-muted">
                Layer {round.revealedCount} of {round.maxStems} ·{" "}
                {audioStatus.toLocaleLowerCase()}
              </p>
              <div
                className="mt-2 flex gap-1.5"
                aria-label={
                  round.revealedCount +
                  " of " +
                  round.maxStems +
                  " layers revealed"
                }
              >
                {Array.from({ length: round.maxStems }, (_, index) => (
                  <span
                    key={index}
                    aria-hidden="true"
                    className={
                      "h-1.5 flex-1 rounded-full " +
                      (index < round.revealedCount
                        ? "bg-primary"
                        : "bg-raised")
                    }
                  />
                ))}
              </div>
            </div>

            {attempt &&
            attempt.id === round.attemptId &&
            attempt.result ? (
              <section className="mt-6 border-y border-border py-4 text-center">
                <h2 className="text-sm font-bold text-score">
                  Protected answer restored
                </h2>
                <p className="mt-1 font-display text-xl font-semibold">
                  {attempt.result.answer.title}
                </p>
                <p className="mt-1 text-sm text-muted">
                  {attempt.result.answer.artist}
                </p>
              </section>
            ) : null}

            {buzzedTeam ? (
              <section className="mt-6 border-y border-border py-5">
                <div className="text-center">
                  <p
                    aria-live="assertive"
                    className="font-display text-2xl font-semibold"
                  >
                    {buzzedTeam.name} buzzed
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    Did they name the song?
                  </p>
                </div>
                <form
                  className="mt-5 grid gap-3 sm:grid-cols-[7rem_1fr_1fr]"
                  onSubmit={(event: FormEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    const points = Number(
                      new FormData(event.currentTarget).get("points"),
                    );
                    void awardRound(buzzedTeam.id, points);
                  }}
                >
                  <label className="grid gap-1 text-sm font-bold">
                    Points
                    <input
                      key={round.attemptId + "-" + round.availablePoints}
                      name="points"
                      type="number"
                      min={0}
                      max={1_000}
                      defaultValue={round.availablePoints}
                      className="min-h-12 rounded-[var(--radius-control)] border border-border-strong bg-soft px-3 text-center text-base font-bold tabular-nums text-score outline-none focus:border-focus focus:ring-2 focus:ring-focus/25"
                    />
                  </label>
                  <Button
                    type="button"
                    variant="danger"
                    className="self-end"
                    onClick={() =>
                      dispatch({
                        type: "LOCK_TEAM",
                        payload: { teamId: buzzedTeam.id },
                      })
                    }
                  >
                    Wrong · lock out
                  </Button>
                  <Button
                    type="submit"
                    className="self-end"
                    disabled={busy || restoringAttempt || !protectedAttemptReady}
                  >
                    Correct · award
                  </Button>
                </form>
              </section>
            ) : (
              <div className="mt-6">
                <p className="text-sm font-bold text-muted">Buzz in</p>
                <ul className="mt-2 divide-y divide-border border-y border-border">
                  {state.teams.map((team) => (
                    <li key={team.id}>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={team.locked}
                        onClick={() =>
                          dispatch({
                            type: "BUZZ",
                            payload: { teamId: team.id },
                          })
                        }
                        className="h-auto min-h-16 w-full justify-between rounded-none px-2 text-left"
                      >
                        <span className="truncate text-base text-foreground">
                          {team.name}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-2 text-sm text-muted">
                          {team.locked ? (
                            <>
                              <LockKeyhole
                                aria-hidden="true"
                                className="size-4"
                              />
                              Locked this layer
                            </>
                          ) : (
                            <>
                              <BellRing
                                aria-hidden="true"
                                className="size-4"
                              />
                              Buzz
                            </>
                          )}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-6">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={busy || restoringAttempt || !protectedAttemptReady}
                onClick={revealLayer}
              >
                {round.revealedCount >= round.maxStems
                  ? "Reveal answer"
                  : "Reveal next layer"}
              </Button>

              <details className="mt-3 border-t border-border pt-3">
                <summary className="flex min-h-12 cursor-pointer list-none items-center text-sm font-bold text-muted focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3">
                  More round actions
                </summary>
                <div className="grid gap-2 pb-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy || restoringAttempt}
                    onClick={replacePuzzle}
                  >
                    <RefreshCw aria-hidden="true" className="size-4" />
                    Replace broken puzzle
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={
                      busy || restoringAttempt || !protectedAttemptReady
                    }
                    onClick={() => void skipRound()}
                  >
                    <SkipForward aria-hidden="true" className="size-4" />
                    Skip round
                  </Button>
                </div>
              </details>
            </div>
          </div>
        ) : null}

        {state.phase === "ROUND_SCORED" && round ? (
          <div className="mx-auto max-w-xl py-8 text-center">
            <p className="text-sm text-muted">Round {round.index}</p>
            <h2 className="mt-2 font-display text-3xl font-semibold">
              {round.skipped
                ? "No points awarded"
                : (state.teams.find(
                    (team) => team.id === round.awardedTeamId,
                  )?.name ?? "Team") +
                  " scores " +
                  round.awardedPoints}
            </h2>
            {attempt &&
            attempt.id === round.attemptId &&
            attempt.result ? (
              <div className="mt-5 border-y border-border py-4">
                <p className="text-sm font-bold text-muted">Answer</p>
                <p className="mt-1 font-display text-xl font-semibold">
                  {attempt.result.answer.title}
                </p>
                <p className="mt-1 text-sm text-muted">
                  {attempt.result.answer.artist}
                </p>
              </div>
            ) : null}
            <Button
              type="button"
              size="lg"
              className="mt-7"
              disabled={
                restoringAttempt ||
                attempt?.id !== round.attemptId ||
                !attempt?.result
              }
              onClick={() => dispatch({ type: "SHOW_LEADERBOARD" })}
            >
              Show leaderboard
              <ArrowRight aria-hidden="true" className="size-5" />
            </Button>
          </div>
        ) : null}

        {state.phase === "LEADERBOARD" || state.phase === "COMPLETE" ? (
          <div className="mx-auto max-w-xl">
            <div className="text-center">
              <h2 className="font-display text-3xl font-semibold">
                {state.phase === "COMPLETE" ? "That’s the show" : "Leaderboard"}
              </h2>
              <p className="mt-2 text-sm text-muted">
                Edit a total if the host needs to correct it.
              </p>
            </div>
            <ol className="mt-6 divide-y divide-border border-y border-border">
              {ranking.map((team, index) => (
                <li
                  key={team.id}
                  className="grid min-h-16 grid-cols-[2rem_1fr_auto] items-center gap-3 py-2"
                >
                  <span className="text-sm font-bold text-muted">
                    {index + 1}
                  </span>
                  <span className="min-w-0 truncate font-bold">
                    {team.name}
                  </span>
                  <label>
                    <span className="sr-only">
                      {team.name} total score
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={state.targetRounds * 1_000}
                      value={team.score}
                      onChange={(event) =>
                        dispatch({
                          type: "OVERRIDE_SCORE",
                          payload: {
                            teamId: team.id,
                            score: Number(event.target.value),
                          },
                        })
                      }
                      className="h-12 w-24 rounded-[var(--radius-control)] border border-border-strong bg-soft px-3 text-right text-lg font-bold tabular-nums text-score outline-none focus:border-focus focus:ring-2 focus:ring-focus/25"
                    />
                  </label>
                </li>
              ))}
            </ol>
            {state.phase === "LEADERBOARD" ? (
              <Button
                type="button"
                size="lg"
                className="mx-auto mt-7 flex"
                onClick={() => dispatch({ type: "ADVANCE" })}
              >
                {state.rounds.length >= state.targetRounds
                  ? "Finish party"
                  : "Next round"}
                <ArrowRight aria-hidden="true" className="size-5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </section>

      {latestEvent ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-8 border-t border-border pt-4 text-sm text-muted"
        >
          {latestEvent.message}
        </p>
      ) : null}

      {state.eventLog.length > 1 ? (
        <details className="mt-2">
          <summary className="flex min-h-12 cursor-pointer list-none items-center text-sm font-bold text-muted focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3">
            Earlier events ({state.eventLog.length - 1})
          </summary>
          <ol className="divide-y divide-border border-y border-border">
            {state.eventLog
              .slice(0, -1)
              .reverse()
              .map((event) => (
                <li
                  key={event.id}
                  className="flex justify-between gap-4 py-3"
                >
                  <p className="text-sm">{event.message}</p>
                  <time
                    dateTime={event.at}
                    className="shrink-0 text-xs text-muted"
                  >
                    {new Date(event.at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </li>
              ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}
