"use client";

import {
  AlertTriangle,
  ArrowRight,
  Award,
  BellRing,
  CircleStop,
  Crown,
  History,
  LockKeyhole,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Trophy,
  Volume2,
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
      <div className="mx-auto grid min-h-[70dvh] max-w-xl place-items-center px-5 text-center">
        <div className="rounded-[2rem] border border-white/10 bg-[#111816] p-8">
          <AlertTriangle aria-hidden="true" className="mx-auto size-9 text-[#f4ba65]" />
          <h1 className="mt-4 text-2xl font-bold text-white">This party is not on this device</h1>
          <p className="mt-3 leading-7 text-[#a9b3b0]">Local party sessions restore only in the browser that created them.</p>
          <Link href="/party" className="mt-6 inline-flex min-h-12 items-center rounded-xl bg-[#88f0c8] px-5 font-bold text-[#07100d] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]">Set up a party</Link>
        </div>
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
  const restoringAttempt = needsProtectedAttempt && !protectedAttemptReady && !error;

  return (
    <div className="mx-auto min-h-[calc(100dvh-5rem)] min-w-0 w-full max-w-7xl pb-[calc(2rem+env(safe-area-inset-bottom))] pt-5 sm:pt-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#88f0c8]">Local party · {state.packKey.replaceAll("-", " ")}</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {state.phase === "COMPLETE" ? "Final scores" : `Round ${Math.min(state.rounds.length + 1, state.targetRounds)} of ${state.targetRounds}`}
          </h1>
        </div>
        <button type="button" onClick={resetParty} className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#a9b3b0] hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">
          <RotateCcw aria-hidden="true" className="size-4" /> New party
        </button>
      </div>

      {error ? <p role="alert" className="mt-5 rounded-xl border border-[#ff7c78]/30 bg-[#ff7c78]/10 p-4 text-sm text-[#ffaaa7]">{error}</p> : null}
      {needsProtectedAttempt && restoringAttempt ? (
        <p role="status" className="mt-5 rounded-xl border border-[#59d9f7]/25 bg-[#59d9f7]/8 p-4 text-sm font-bold text-[#b7effc]">
          Restoring protected round…
        </p>
      ) : null}
      {needsProtectedAttempt && !restoringAttempt && !protectedAttemptReady ? (
        <button
          type="button"
          onClick={() => {
            setError(undefined);
            setRestoreNonce((value) => value + 1);
          }}
          className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-xl border border-[#59d9f7]/30 px-4 text-sm font-bold text-[#b7effc] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
        >
          <RefreshCw aria-hidden="true" className="size-4" /> Retry protected round
        </button>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.25fr_0.75fr]">
        <section aria-labelledby="round-stage-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7">
          <h2 id="round-stage-heading" className="sr-only">Round stage</h2>

          {state.phase === "SETUP" ? (
            <div className="grid min-h-[30rem] place-items-center text-center">
              <div className="max-w-md">
                <span className="mx-auto grid size-20 place-items-center rounded-full border border-[#88f0c8]/25 bg-[#88f0c8]/8 text-[#88f0c8]">
                  <Volume2 aria-hidden="true" className="size-8" />
                </span>
                <p className="mt-6 text-sm font-bold uppercase tracking-[0.2em] text-[#8e9a96]">Host control</p>
                <h2 className="mt-2 text-3xl font-bold text-white">Ready for the next cue?</h2>
                <p className="mt-3 leading-7 text-[#a9b3b0]">Starting creates a protected server attempt. Hidden layers and the answer never enter local party storage.</p>
                <button type="button" disabled={busy} onClick={startRound} className="mt-7 inline-flex min-h-14 items-center gap-2 rounded-2xl bg-[#88f0c8] px-7 font-extrabold text-[#07100d] hover:bg-[#a3f5d7] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]">
                  <Play aria-hidden="true" className="size-5 fill-current" /> {busy ? "Preparing…" : `Start round ${state.rounds.length + 1}`}
                </button>
              </div>
            </div>
          ) : null}

          {state.phase === "ROUND_ACTIVE" && round ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-bold uppercase tracking-[0.18em] text-[#8e9a96]">Available score</p>
                  <p aria-live="polite" className="mt-1 text-4xl font-extrabold tabular-nums text-[#f4ba65]">{round.availablePoints}</p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={restoringAttempt || !protectedAttemptReady}
                    onClick={() => audioStatus === "PLAYING" ? audioRef.current?.pause() : void audioRef.current?.play()}
                    className="grid size-16 place-items-center rounded-full bg-[#88f0c8] text-[#07100d] shadow-lg shadow-[#88f0c8]/15 hover:bg-[#a3f5d7] disabled:cursor-wait disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]"
                    aria-label={audioStatus === "PLAYING" ? "Pause arrangement" : "Play arrangement"}
                  >
                    {audioStatus === "PLAYING" ? <Pause aria-hidden="true" className="size-6 fill-current" /> : <Play aria-hidden="true" className="ml-0.5 size-6 fill-current" />}
                  </button>
                  <button type="button" disabled={restoringAttempt || !protectedAttemptReady} onClick={() => void audioRef.current?.replay()} className="grid size-12 place-items-center self-center rounded-full border border-white/12 text-[#d7dfdc] hover:bg-white/5 disabled:cursor-wait disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]" aria-label="Replay from the beginning">
                    <RefreshCw aria-hidden="true" className="size-5" />
                  </button>
                </div>
              </div>

              <div className="mt-7" aria-label={`${round.revealedCount} of ${round.maxStems} layers revealed`}>
                <div className="flex gap-2">
                  {Array.from({ length: round.maxStems }, (_, index) => (
                    <span key={index} className={`h-2 flex-1 rounded-full ${index < round.revealedCount ? "bg-[#88f0c8]" : "bg-white/10"}`} />
                  ))}
                </div>
                <p className="mt-2 text-sm text-[#8e9a96]">Layer {round.revealedCount} of {round.maxStems} · {audioStatus.toLocaleLowerCase()}</p>
              </div>

              {attempt && attempt.id === round.attemptId && attempt.result ? (
                <div className="mt-7 rounded-2xl border border-[#f4ba65]/30 bg-[#f4ba65]/8 p-5 text-center">
                  <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#f4ba65]">Protected answer restored</p>
                  <p className="mt-2 text-xl font-extrabold text-white">{attempt.result.answer.title}</p>
                  <p className="mt-1 text-sm text-[#d7dfdc]">{attempt.result.answer.artist}</p>
                  <p className="mt-3 text-sm text-[#a9b3b0]">Award the team that answered, or skip this round.</p>
                </div>
              ) : null}

              {buzzedTeam ? (
                <div className="mt-7 rounded-2xl border border-[#f4ba65]/30 bg-[#f4ba65]/8 p-5 text-center">
                  <BellRing aria-hidden="true" className="mx-auto size-7 text-[#f4ba65]" />
                  <p aria-live="assertive" className="mt-2 text-2xl font-extrabold text-white">{buzzedTeam.name} buzzed</p>
                  <p className="mt-1 text-sm text-[#a9b3b0]">Did they name the song?</p>
                  <form
                    className="mt-5 grid gap-3 sm:grid-cols-[7rem_1fr_1fr]"
                    onSubmit={(event: FormEvent<HTMLFormElement>) => {
                      event.preventDefault();
                      const points = Number(new FormData(event.currentTarget).get("points"));
                      void awardRound(buzzedTeam.id, points);
                    }}
                  >
                    <label className="grid gap-1 text-left text-xs font-bold uppercase tracking-wide text-[#8e9a96]">
                      Points
                      <input
                        key={`${round.attemptId}-${round.availablePoints}`}
                        name="points"
                        type="number"
                        min={0}
                        max={1_000}
                        defaultValue={round.availablePoints}
                        className="min-h-14 rounded-xl border border-white/12 bg-[#0b100f] px-3 text-center text-base font-extrabold tabular-nums text-[#f4ba65] outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
                      />
                    </label>
                    <button type="button" onClick={() => dispatch({ type: "LOCK_TEAM", payload: { teamId: buzzedTeam.id } })} className="min-h-14 self-end rounded-xl border border-[#ff7c78]/30 bg-[#ff7c78]/8 px-4 font-bold text-[#ffaaa7] hover:bg-[#ff7c78]/12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">Wrong · lock out</button>
                    <button type="submit" disabled={busy || restoringAttempt || !protectedAttemptReady} className="min-h-14 self-end rounded-xl bg-[#f4ba65] px-4 font-extrabold text-[#171006] hover:bg-[#ffd38f] disabled:cursor-wait disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">Correct · award</button>
                  </form>
                </div>
              ) : (
                <div className="mt-7 grid gap-3 sm:grid-cols-2">
                  {state.teams.map((team) => (
                    <button
                      key={team.id}
                      type="button"
                      disabled={team.locked}
                      onClick={() => dispatch({ type: "BUZZ", payload: { teamId: team.id } })}
                      className="relative min-h-24 rounded-2xl border border-white/12 bg-black/20 px-5 text-left transition hover:border-[#88f0c8]/35 hover:bg-[#88f0c8]/5 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
                    >
                      <span className="block text-lg font-extrabold text-white">{team.name}</span>
                      <span className="mt-1 inline-flex items-center gap-1.5 text-sm text-[#8e9a96]">
                        {team.locked ? <><LockKeyhole aria-hidden="true" className="size-3.5" /> Locked this layer</> : <><BellRing aria-hidden="true" className="size-3.5" /> Buzz</>}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-7 grid gap-3 border-t border-white/10 pt-6 sm:grid-cols-3">
                <button type="button" disabled={busy || restoringAttempt || !protectedAttemptReady} onClick={revealLayer} className="min-h-12 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">{round.revealedCount >= round.maxStems ? "Reveal answer" : "Reveal next layer"}</button>
                <button type="button" disabled={busy || restoringAttempt} onClick={replacePuzzle} className="min-h-12 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">Replace broken puzzle</button>
                <button type="button" disabled={busy || restoringAttempt || !protectedAttemptReady} onClick={() => void skipRound()} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><SkipForward aria-hidden="true" className="size-4" /> Skip round</button>
              </div>
            </div>
          ) : null}

          {state.phase === "ROUND_SCORED" && round ? (
            <div className="grid min-h-[30rem] place-items-center text-center">
              <div>
                {round.skipped ? <CircleStop aria-hidden="true" className="mx-auto size-14 text-[#8e9a96]" /> : <Award aria-hidden="true" className="mx-auto size-14 text-[#f4ba65]" />}
                <p className="mt-5 text-sm font-bold uppercase tracking-[0.2em] text-[#8e9a96]">Round {round.index}</p>
                <h2 className="mt-2 text-4xl font-extrabold text-white">
                  {round.skipped ? "No points awarded" : `${state.teams.find((team) => team.id === round.awardedTeamId)?.name} scores ${round.awardedPoints}`}
                </h2>
                {attempt && attempt.id === round.attemptId && attempt.result ? <div className="mx-auto mt-5 max-w-md rounded-2xl border border-white/10 bg-black/20 p-4"><p className="text-xs font-bold uppercase tracking-[0.16em] text-[#8e9a96]">Answer</p><p className="mt-1 text-xl font-extrabold text-white">{attempt.result.answer.title}</p><p className="mt-1 text-sm text-[#a9b3b0]">{attempt.result.answer.artist}</p></div> : null}
                <button type="button" disabled={restoringAttempt || attempt?.id !== round.attemptId || !attempt?.result} onClick={() => dispatch({ type: "SHOW_LEADERBOARD" })} className="mt-8 inline-flex min-h-14 items-center gap-2 rounded-2xl bg-[#88f0c8] px-7 font-extrabold text-[#07100d] disabled:cursor-wait disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]">Show leaderboard <ArrowRight aria-hidden="true" className="size-5" /></button>
              </div>
            </div>
          ) : null}

          {(state.phase === "LEADERBOARD" || state.phase === "COMPLETE") ? (
            <div>
              <div className="text-center">
                {state.phase === "COMPLETE" ? <Trophy aria-hidden="true" className="mx-auto size-14 text-[#f4ba65]" /> : <Crown aria-hidden="true" className="mx-auto size-12 text-[#f4ba65]" />}
                <h2 className="mt-4 text-3xl font-extrabold text-white">{state.phase === "COMPLETE" ? "That’s the show" : "Leaderboard"}</h2>
              </div>
              <ol className="mx-auto mt-7 max-w-xl space-y-3">
                {ranking.map((team, index) => (
                  <li key={team.id} className="grid grid-cols-[2.5rem_1fr_auto] items-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-4">
                    <span className={`grid size-10 place-items-center rounded-xl font-extrabold ${index === 0 ? "bg-[#f4ba65] text-[#171006]" : "bg-white/5 text-[#a9b3b0]"}`}>{index + 1}</span>
                    <span className="font-bold text-white">{team.name}</span>
                    <label className="flex items-center gap-2">
                      <span className="sr-only">{team.name} total score</span>
                      <input
                        type="number"
                        min={0}
                        max={10_000}
                        value={team.score}
                        onChange={(event) => dispatch({ type: "OVERRIDE_SCORE", payload: { teamId: team.id, score: Number(event.target.value) } })}
                        className="h-12 w-24 rounded-xl border border-white/12 bg-[#0b100f] px-3 text-right text-lg font-extrabold tabular-nums text-[#f4ba65] outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
                      />
                    </label>
                  </li>
                ))}
              </ol>
              {state.phase === "LEADERBOARD" ? (
                <button type="button" onClick={() => dispatch({ type: "ADVANCE" })} className="mx-auto mt-7 flex min-h-14 items-center gap-2 rounded-2xl bg-[#88f0c8] px-7 font-extrabold text-[#07100d] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]">{state.rounds.length >= state.targetRounds ? "Finish party" : "Next round"}<ArrowRight aria-hidden="true" className="size-5" /></button>
              ) : null}
            </div>
          ) : null}
        </section>

        <aside className="space-y-6">
          <section aria-labelledby="scoreboard-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-5">
            <h2 id="scoreboard-heading" className="text-sm font-bold uppercase tracking-[0.18em] text-[#8e9a96]">Scoreboard</h2>
            <ul className="mt-4 space-y-2">
              {ranking.map((team, index) => (
                <li key={team.id} className="flex min-h-14 items-center gap-3 rounded-xl bg-black/20 px-4">
                  <span className="text-sm font-bold text-[#8e9a96]">{index + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-bold text-white">{team.name}</span>
                  <span className="font-extrabold tabular-nums text-[#f4ba65]">{team.score}</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="event-log-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-5">
            <div className="flex items-center gap-2">
              <History aria-hidden="true" className="size-4 text-[#88f0c8]" />
              <h2 id="event-log-heading" className="text-sm font-bold uppercase tracking-[0.18em] text-[#8e9a96]">Event log</h2>
            </div>
            <ol className="mt-4 max-h-80 space-y-4 overflow-auto pr-1">
              {[...state.eventLog].reverse().map((event) => (
                <li key={event.id} className="border-l border-white/10 pl-3">
                  <p className="text-sm leading-5 text-[#d7dfdc]">{event.message}</p>
                  <time dateTime={event.at} className="mt-1 block text-xs text-[#74807c]">{new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
