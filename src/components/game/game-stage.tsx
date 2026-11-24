"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Lightbulb, LoaderCircle, RotateCw, SkipForward } from "lucide-react";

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
    <div className="mx-auto max-w-2xl py-6 sm:py-8" aria-busy="true" aria-label="Loading music puzzle">
      <div className="h-5 w-24 animate-soft-pulse rounded bg-border" />
      <div className="mt-3 h-8 w-48 animate-soft-pulse rounded bg-border" />
      <div className="mx-auto mt-12 size-20 animate-soft-pulse rounded-full bg-border sm:size-24" />
      <div className="mt-12 h-12 animate-soft-pulse rounded-lg bg-border" />
    </div>
  );
}

function StageUnavailable({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="mx-auto flex min-h-[65dvh] max-w-md items-center py-10 text-center">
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
    <div className="mx-auto max-w-2xl py-5 sm:py-8">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>

      <header className="mb-5 border-b border-border pb-4">
        <Link href={exitHref} className="inline-flex min-h-12 items-center gap-1.5 rounded-md pr-2 text-sm font-bold text-muted hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" />
          Exit
        </Link>
        <div className="mt-1 flex items-end justify-between gap-4">
          <div>
            <p className="text-sm text-muted">{modeLabel} #{puzzle.puzzleNumber}</p>
            <h1 className="mt-0.5 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
              {active ? "Guess the song" : snapshot.status === "SOLVED" ? "You got it" : "Full mix"}
            </h1>
          </div>
          <div className="shrink-0 text-right">
            <p className="font-display text-2xl font-semibold text-score tabular-nums">{formatScore(snapshot.score)}</p>
            {snapshot.mode === "DAILY" ? (
              <p className="text-xs text-muted">Next <Countdown target={puzzle.nextRolloverAt} compact /></p>
            ) : null}
          </div>
        </div>
      </header>

      {snapshot.result ? <div className="mb-6"><ResultCard snapshot={snapshot} /></div> : null}

      {active ? <SongClues puzzle={puzzle} /> : null}

      <AudioConsole
        state={audio.state}
        fallbackDuration={puzzle.durationSeconds}
        onToggle={() => void audio.toggle()}
        onReplay={() => void audio.replay()}
        onRetry={() => void audio.retry()}
      />

      {active ? (
        <section aria-label="Answer controls" className="mt-6 border-t border-border pt-5">
          <GuessCombobox
            loading={busyAction === "guess"}
            disabled={busyAction !== null}
            onSubmit={async (guess) => Boolean(await submitGuess(guess))}
          />

          {error ? (
            <p role="alert" className="mt-3 border-l-2 border-danger pl-3 text-sm text-danger-foreground">
              {error}
            </p>
          ) : null}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button variant="ghost" onClick={() => void hint()} disabled={busyAction !== null}>
              {busyAction === "hint" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <Lightbulb aria-hidden="true" className="size-4" />}
              Hint <span className="text-score">−{puzzle.scoring.defaultHintPenalty}</span>
            </Button>
            <Button
              variant={finalCue ? "danger" : "outline"}
              onClick={() => void reveal(finalCue)}
              disabled={busyAction !== null}
              aria-label={finalCue ? "Give up" : "Next cue"}
            >
              {busyAction === "reveal" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <SkipForward aria-hidden="true" className="size-4" />}
              {finalCue ? "Give up" : <>Next <span className="text-score">−{puzzle.scoring.extraStemPenalty}</span></>}
            </Button>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="layers-title" className="mt-7 border-t border-border pt-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="layers-title" className="font-display text-lg font-semibold">Layers</h2>
          <span className="text-sm text-muted tabular-nums">
            {active ? snapshot.revealedCount : puzzle.slots.length}/{puzzle.slots.length}
          </span>
        </div>
        <CueRack slots={puzzle.slots} revealedCount={snapshot.revealedCount} newestSlot={newestSlot} terminal={!active} />
      </section>

      {snapshot.hints.length > 0 ? (
        <section aria-labelledby="hints-title" className="mt-6 border-t border-border pt-5">
          <h2 id="hints-title" className="font-display text-lg font-semibold">Hints</h2>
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
          <h2 id="guesses-title" className="font-display text-lg font-semibold">Guesses</h2>
          <ol className="mt-2 divide-y divide-border">
            {snapshot.guesses.map((guess, index) => (
              <li key={guess.id} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                <span className={cn("truncate", guess.correct ? "font-bold text-primary" : "text-muted")}>{guess.submittedText}</span>
                <span className={cn("shrink-0 text-xs font-bold", guess.correct ? "text-primary" : "text-danger")}>{guess.correct ? "Correct" : `Miss ${index + 1}`}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
