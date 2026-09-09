"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Clock3, Lightbulb, LoaderCircle, RotateCw, SkipForward } from "lucide-react";

import { cn, formatScore } from "@/lib/utils";
import { useAttempt, type AttemptSource } from "@/hooks/use-attempt";
import { useAudioPlayer } from "@/hooks/use-audio-player";
import { AudioConsole } from "@/components/game/audio-console";
import { CueRack } from "@/components/game/cue-rack";
import { GuessCombobox } from "@/components/game/guess-combobox";
import { ResultCard } from "@/components/game/result-card";
import { Countdown } from "@/components/home/countdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

function StageSkeleton() {
  return (
    <div className="py-8 sm:py-12" aria-busy="true" aria-label="Loading music puzzle">
      <div className="h-4 w-32 animate-soft-pulse rounded bg-border" />
      <div className="mt-4 h-10 w-64 animate-soft-pulse rounded-xl bg-border" />
      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(22rem,0.85fr)]">
        <div className="h-[28rem] animate-soft-pulse rounded-[var(--radius-hero)] border border-border bg-surface" />
        <div className="h-[32rem] animate-soft-pulse rounded-[var(--radius-hero)] border border-border bg-surface" />
      </div>
    </div>
  );
}

function StageUnavailable({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="mx-auto flex min-h-[70dvh] max-w-xl items-center py-10">
      <Card className="w-full text-center">
        <CardContent className="py-10 sm:py-12">
          <span className="mx-auto grid size-14 place-items-center rounded-2xl border border-score/30 bg-score/10 text-score">
            <AlertTriangle aria-hidden="true" className="size-7" />
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight">The signal slipped away</h1>
          <p className="mx-auto mt-2 max-w-sm leading-6 text-muted">{message}</p>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <Button onClick={retry}>
              <RotateCw aria-hidden="true" className="size-4" />
              Try again
            </Button>
            <Button asChild variant="outline">
              <Link href="/practice">Browse practice</Link>
            </Button>
          </div>
          <div className="mx-auto mt-8 flex max-w-xs items-end justify-center gap-2" aria-hidden="true">
            {[28, 54, 78, 42, 66, 34, 50].map((height, index) => (
              <span key={index} className="w-2 rounded-full bg-border-strong" style={{ height }} />
            ))}
          </div>
        </CardContent>
      </Card>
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
    const timer = window.setTimeout(() => setNewestSlot(undefined), 2200);
    return () => window.clearTimeout(timer);
  }, [newestSlot]);

  if (loading) return <StageSkeleton />;
  if (!snapshot || !puzzle) return <StageUnavailable message={error ?? "Today’s mix could not be loaded."} retry={() => void reload()} />;

  const active = snapshot.status === "ACTIVE";
  const finalCue = snapshot.revealedCount >= puzzle.slots.length;
  const modeLabel = snapshot.mode === "DAILY" ? "Daily signal" : snapshot.mode === "PRACTICE" ? "Practice stage" : "Party round";

  return (
    <div className="py-6 sm:py-10">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>

      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 sm:mb-8">
        <div>
          {snapshot.mode !== "DAILY" && (
            <Link href={snapshot.mode === "PRACTICE" ? "/practice" : "/party"} className="mb-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg text-sm font-bold text-muted hover:text-foreground">
              <ArrowLeft aria-hidden="true" className="size-4" />
              Back to {snapshot.mode === "PRACTICE" ? "practice" : "party"}
            </Link>
          )}
          <div className="flex items-center gap-2">
            <Badge>{modeLabel}</Badge>
            <span className="text-sm text-muted">#{puzzle.puzzleNumber}</span>
          </div>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">
            {active ? "What’s in the mix?" : snapshot.status === "SOLVED" ? "You found the signal" : "That was the full mix"}
          </h1>
        </div>
        <div className="flex items-center gap-4 rounded-xl border border-border bg-surface/70 px-4 py-2.5">
          <div>
            <p className="text-[0.68rem] font-bold tracking-[0.14em] text-muted uppercase">Score</p>
            <p className="font-display text-xl font-semibold text-score tabular-nums">{formatScore(snapshot.score)}</p>
          </div>
          {snapshot.mode === "DAILY" && (
            <>
              <span className="h-8 w-px bg-border" aria-hidden="true" />
              <div>
                <p className="text-[0.68rem] font-bold tracking-[0.14em] text-muted uppercase">New cue</p>
                <Countdown target={puzzle.nextRolloverAt} compact />
              </div>
            </>
          )}
        </div>
      </header>

      {snapshot.result && <div className="mb-6"><ResultCard snapshot={snapshot} /></div>}

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.12fr)_minmax(22rem,0.88fr)]">
        <div className="order-1 min-w-0 lg:col-start-1 lg:row-start-1">
          <AudioConsole
            state={audio.state}
            fallbackDuration={puzzle.durationSeconds}
            onToggle={() => void audio.toggle()}
            onReplay={() => void audio.replay()}
            onRetry={() => void audio.retry()}
          />
        </div>

        <aside aria-label="Answer controls" className="order-2 min-w-0 space-y-4 lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1 lg:row-span-2">
          {active ? (
            <Card className="border-border-strong">
              <CardContent className="space-y-5">
                <div>
                  <p className="text-xs font-bold tracking-[0.14em] text-primary uppercase">Your answer</p>
                  <p className="mt-1 text-sm leading-6 text-muted">
                    One answer action per cue. Pick a match or type an exact title.
                  </p>
                </div>
                <GuessCombobox
                  loading={busyAction === "guess"}
                  disabled={busyAction !== null}
                  onSubmit={async (guess) => {
                    return Boolean(await submitGuess(guess));
                  }}
                />
                {error && (
                  <p role="alert" className="rounded-xl border border-danger/30 bg-danger/8 px-3.5 py-3 text-sm text-danger-foreground">
                    {error}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3 border-t border-border pt-5">
                  <Button variant="secondary" onClick={() => void hint()} disabled={busyAction !== null}>
                    {busyAction === "hint" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <Lightbulb aria-hidden="true" className="size-4" />}
                    Hint <span className="text-score">−{puzzle.scoring.defaultHintPenalty}</span>
                  </Button>
                  <Button variant={finalCue ? "danger" : "outline"} onClick={() => void reveal(finalCue)} disabled={busyAction !== null}>
                    {busyAction === "reveal" ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <SkipForward aria-hidden="true" className="size-4" />}
                    {finalCue ? "Give up" : "Next cue"}
                  </Button>
                </div>
                {!finalCue && (
                  <p className="text-center text-xs text-muted">
                    Revealing another cue costs <span className="font-bold text-score">{puzzle.scoring.extraStemPenalty} points</span>.
                  </p>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent>
                <p className="text-xs font-bold tracking-[0.14em] text-primary uppercase">Full arrangement</p>
                <h2 className="mt-1 font-display text-xl font-semibold">Every cue is unlocked</h2>
                <p className="mt-2 text-sm leading-6 text-muted">Replay the complete mix, then try another puzzle when your ears are ready.</p>
                <Button asChild className="mt-5 w-full">
                  <Link href="/practice">Choose a practice mix</Link>
                </Button>
              </CardContent>
            </Card>
          )}

          {snapshot.hints.length > 0 && (
            <Card aria-labelledby="hints-title">
              <CardContent>
                <h2 id="hints-title" className="font-display text-lg font-semibold">Signal notes</h2>
                <ol className="mt-3 space-y-2.5">
                  {snapshot.hints.map((item, index) => (
                    <li key={`${item.type}-${index}`} className="flex gap-3 rounded-xl border border-info/20 bg-info/[0.06] px-3.5 py-3 text-sm leading-6">
                      <span className="font-bold text-info tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                      <span>{item.content}</span>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          {snapshot.guesses.length > 0 && (
            <Card aria-labelledby="guesses-title">
              <CardContent>
                <div className="flex items-center justify-between gap-3">
                  <h2 id="guesses-title" className="font-display text-lg font-semibold">Answer log</h2>
                  <Badge variant="muted">{snapshot.guesses.length} {snapshot.guesses.length === 1 ? "answer" : "answers"}</Badge>
                </div>
                <ol className="mt-3 space-y-2">
                  {snapshot.guesses.map((guess, index) => (
                    <li key={guess.id} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-background/30 px-3 py-2 text-sm">
                      <span className={cn("truncate", guess.correct ? "font-bold text-primary" : "text-muted")}>{guess.submittedText}</span>
                      <span className={cn("shrink-0 text-xs font-bold", guess.correct ? "text-primary" : "text-danger")}>{guess.correct ? "Correct" : `Miss ${index + 1}`}</span>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          <p className="flex items-center justify-center gap-2 text-xs text-muted">
            <Clock3 aria-hidden="true" className="size-3.5" />
            Replay and pause never affect your score.
          </p>
        </aside>

        <Card aria-labelledby="cue-rack-title" className="order-3 min-w-0 lg:col-start-1 lg:row-start-2">
          <CardContent>
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold tracking-[0.14em] text-primary uppercase">Progressive mix</p>
                <h2 id="cue-rack-title" className="mt-1 font-display text-xl font-semibold">Cue rack</h2>
              </div>
              <span className="rounded-full border border-border bg-background/40 px-3 py-1 text-sm font-bold text-muted tabular-nums">
                  {active ? snapshot.revealedCount : puzzle.slots.length}/{puzzle.slots.length}
              </span>
            </div>
            <CueRack slots={puzzle.slots} revealedCount={snapshot.revealedCount} newestSlot={newestSlot} terminal={!active} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
