"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, LoaderCircle, RotateCw } from "lucide-react";

import { cn, formatScore } from "@/lib/utils";
import { useAttempt, type AttemptSource } from "@/hooks/use-attempt";
import { useAudioPlayer } from "@/hooks/use-audio-player";
import { AudioConsole } from "@/components/game/audio-console";
import { CueRack } from "@/components/game/cue-rack";
import { GuessCombobox } from "@/components/game/guess-combobox";
import { ResultCard } from "@/components/game/result-card";
import { SongClues } from "@/components/game/song-clues";
import { Countdown } from "@/components/home/countdown";
import { Button } from "@/components/ui/button";

function StageSkeleton() {
  return (
    <div className="mx-auto min-h-[28rem] max-w-[46rem] py-7 sm:py-10" aria-busy="true" aria-label="Loading music puzzle">
      <p className="text-sm text-muted">Loading your puzzle…</p>
      <div className="mt-8 h-48 rounded-xl border border-border bg-soft" />
    </div>
  );
}

function StageUnavailable({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="mx-auto flex min-h-[28rem] max-w-md items-center py-10 text-center">
      <section className="w-full" aria-labelledby="unavailable-title">
        <AlertTriangle aria-hidden="true" className="mx-auto size-6 text-score" />
        <h1 id="unavailable-title" className="mt-4 font-display text-2xl font-semibold">Puzzle unavailable</h1>
        <p className="mt-2 leading-6 text-muted">{message}</p>
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          <Button onClick={retry}>
            <RotateCw aria-hidden="true" className="size-4" />
            Try again
          </Button>
          <Button asChild variant="outline">
            <Link href="/practice">Practice instead</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}

export function GameStage({ source }: { source: AttemptSource }) {
  const { announcement, busyAction, error, hint, loading, puzzle, reload, reveal, snapshot, submitGuess } = useAttempt(source);
  const audio = useAudioPlayer(snapshot?.media ?? []);
  const previousAttemptId = useRef<string | null>(null);
  const previousRevealed = useRef<number | null>(null);
  const [newestSlot, setNewestSlot] = useState<number | undefined>(undefined);
  const snapshotId = snapshot?.id;
  const revealedCount = snapshot?.revealedCount;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousStatus = useRef<string | undefined>(undefined);
  const attemptStatus = snapshot?.status;

  useEffect(() => {
    if (previousStatus.current === "ACTIVE" && attemptStatus && attemptStatus !== "ACTIVE") {
      headingRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    }
    previousStatus.current = attemptStatus;
  }, [attemptStatus]);

  useEffect(() => {
    if (!snapshotId || revealedCount === undefined) return;
    if (previousAttemptId.current !== snapshotId) {
      previousAttemptId.current = snapshotId;
      previousRevealed.current = revealedCount;
      setNewestSlot(undefined);
      return;
    }
    if (previousRevealed.current !== null && revealedCount > previousRevealed.current) {
      setNewestSlot(revealedCount);
    }
    previousRevealed.current = revealedCount;
  }, [revealedCount, snapshotId]);

  useEffect(() => {
    if (newestSlot === undefined) return;
    const timer = window.setTimeout(() => setNewestSlot(undefined), 1600);
    return () => window.clearTimeout(timer);
  }, [newestSlot]);

  if (loading) return <StageSkeleton />;
  if (!snapshot || !puzzle) return <StageUnavailable message={error ?? "This puzzle could not be loaded."} retry={() => void reload()} />;

  const active = snapshot.status === "ACTIVE";
  const finalCue = snapshot.revealedCount >= puzzle.slots.length;
  const modeLabel = snapshot.mode === "DAILY" ? "Daily" : snapshot.mode === "PRACTICE" ? "Practice" : "Party";
  const exitHref = snapshot.mode === "DAILY" ? "/" : snapshot.mode === "PRACTICE" ? "/practice" : "/party";

  return (
    <div className="mx-auto max-w-[46rem] py-6 sm:py-9">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>

      <header className="mb-6">
        {snapshot.mode !== "DAILY" ? (
          <Link href={exitHref} className="mb-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-muted hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-4" />
            Exit
          </Link>
        ) : null}
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-sm text-muted">{modeLabel}{snapshot.mode === "DAILY" ? ` #${puzzle.puzzleNumber}` : ""}</p>
            <h1 ref={headingRef} className="mt-1 scroll-mt-5 font-display text-[1.75rem] leading-tight font-semibold tracking-tight sm:text-[2rem]">
              {active ? "Guess the song" : snapshot.status === "SOLVED" ? "You got it" : "Full mix"}
            </h1>
          </div>
          <div className="shrink-0 text-right">
            {active ? <><p className="text-[0.8125rem] text-muted">Score</p><p className="font-display text-2xl font-semibold tabular-nums">{formatScore(snapshot.score)}</p></> : null}
          </div>
        </div>
        {active ? <p className="mt-2 text-sm leading-6 text-muted">Name the song as its instruments join the mix.</p> : null}
      </header>

      {snapshot.result ? <div className="mb-5"><ResultCard snapshot={snapshot} /></div> : null}

      <section aria-labelledby="layers-title" className="rounded-xl border border-border bg-soft p-4 sm:p-6">
        <div className="mb-4 flex items-baseline justify-between gap-3">
          <h2 id="layers-title" className="text-sm font-bold">{active ? "Your mix" : "The full mix"}</h2>
          <span className="text-[0.8125rem] text-muted tabular-nums">
            {active ? snapshot.revealedCount : puzzle.slots.length} / {puzzle.slots.length} cues
          </span>
        </div>
        <AudioConsole
          state={audio.state}
          fallbackDuration={puzzle.durationSeconds}
          onToggle={() => void audio.toggle()}
          onReplay={() => void audio.replay()}
          onRetry={() => void audio.retry()}
        />
        <div className="mt-6">
          <CueRack slots={puzzle.slots} revealedCount={snapshot.revealedCount} newestSlot={newestSlot} terminal={!active} />
        </div>
      </section>

      {active ? <SongClues puzzle={puzzle} /> : null}

      {active ? (
        <section aria-label="Answer controls" className="mt-5">
          <GuessCombobox
            loading={busyAction === "guess"}
            disabled={busyAction !== null}
            onSubmit={async (guess) => Boolean(await submitGuess(guess))}
          />

          {error ? (
            <p role="alert" className="mt-3 text-sm text-danger-foreground">
              {error}
            </p>
          ) : null}

          <div className="mt-3 flex items-center justify-between gap-3">
            <Button variant="ghost" className="-ml-3 px-3" onClick={() => void hint()} disabled={busyAction !== null}>
              {busyAction === "hint" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
              Hint <span className="font-normal">−{puzzle.scoring.defaultHintPenalty}</span>
            </Button>
            <Button
              variant={finalCue ? "danger" : "outline"}
              onClick={() => void reveal(finalCue)}
              disabled={busyAction !== null}
              aria-label={finalCue ? "Give up" : "Next cue"}
            >
              {busyAction === "reveal" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
              {finalCue ? "Give up" : <>Next cue <span className="font-normal text-muted">−{puzzle.scoring.extraStemPenalty}</span></>}
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.hints.length > 0 ? (
        <section aria-labelledby="hints-title" className="mt-6 border-t border-border pt-5">
          <h2 id="hints-title" className="text-sm font-bold">Hints</h2>
          <ol className="mt-2 divide-y divide-border">
            {snapshot.hints.map((item, index) => (
              <li key={`${item.type}-${index}`} className="flex gap-3 py-2.5 text-sm leading-6">
                <span className="text-muted tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                <span>{item.content}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {snapshot.guesses.length > 0 ? (
        <section aria-labelledby="guesses-title" className="mt-6 border-t border-border pt-5">
          <h2 id="guesses-title" className="text-sm font-bold">Guesses</h2>
          <ol className="mt-2 divide-y divide-border">
            {snapshot.guesses.map((guess, index) => (
              <li key={guess.id} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                <span className={cn("truncate", guess.correct ? "font-bold text-primary" : "text-muted")}>{guess.submittedText}</span>
                <span className={cn("shrink-0 text-[0.8125rem] font-bold", guess.correct ? "text-primary" : "text-danger")}>{guess.correct ? "Correct" : `Miss ${index + 1}`}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <footer className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border pt-3 text-[0.8125rem] text-muted">
        <Link href="/how-to-play" className="inline-flex min-h-11 items-center font-bold underline-offset-4 hover:text-foreground hover:underline">How to play</Link>
        {snapshot.mode === "DAILY" ? <p>Next daily in <Countdown target={puzzle.nextRolloverAt} compact /></p> : null}
      </footer>
    </div>
  );
}
