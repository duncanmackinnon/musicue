"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, RotateCcw, Share2, Trophy } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

function formatViewCount(value: string): { compact: string; exact: string } | null {
  if (!/^\d+$/u.test(value)) return null;
  try {
    const count = BigInt(value);
    return {
      compact: new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(count),
      exact: new Intl.NumberFormat("en-US").format(count),
    };
  } catch {
    return null;
  }
}

export function ResultCard({ snapshot }: { snapshot: AttemptSnapshot }) {
  const result = snapshot.result;
  const [copied, setCopied] = useState(false);
  if (!result) return null;

  const solved = snapshot.status === "SOLVED";
  const youtubeViews = result.answer.youtubeViewCount
    ? formatViewCount(result.answer.youtubeViewCount)
    : null;
  const scoreBreakdown = [
    ["Base", snapshot.puzzle.scoring.base],
    ["Extra cues", -Math.max(0, result.stemsRevealed - 1) * snapshot.puzzle.scoring.extraStemPenalty],
    ["Misses", -result.wrongGuesses * snapshot.puzzle.scoring.wrongGuessPenalty],
    ["Hints", -snapshot.hints.reduce((total, hint) => total + hint.penalty, 0)],
  ] as const;
  const share = async () => {
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ text: result.shareText, title: "MusiCue result" });
      } else {
        await navigator.clipboard.writeText(result.shareText);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(result.shareText);
        setCopied(true);
      } catch {
        // The visible share text remains available if clipboard access is blocked.
      }
    }
  };

  return (
    <section aria-labelledby="result-title" className="animate-cue-in overflow-hidden rounded-[var(--radius-hero)] border border-border-strong bg-surface shadow-[var(--shadow-stage)]">
      <div className="relative overflow-hidden border-b border-border bg-soft px-5 py-8 text-center sm:px-8">
        <div className="absolute inset-x-0 top-0 mx-auto h-36 max-w-lg rounded-full bg-primary/8 blur-3xl" aria-hidden="true" />
        {result.answer.artworkUrl ? (
          // Private artwork is served through an expiring same-origin grant;
          // administrator-supplied HTTPS covers also need unrestricted hosts.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={result.answer.artworkUrl} alt={`${result.answer.title} cover artwork`} referrerPolicy="no-referrer" className="relative mx-auto size-24 rounded-2xl border border-white/12 object-cover shadow-xl shadow-black/30" />
        ) : (
          <span className="relative mx-auto grid size-14 place-items-center rounded-2xl border border-score/30 bg-score/10 text-score">
            <Trophy aria-hidden="true" className="size-7" />
          </span>
        )}
        <Badge variant={solved ? "default" : "muted"} className="relative mt-4">
          {solved ? "Signal found" : "Mix complete"}
        </Badge>
        <h2 id="result-title" className="relative mt-3 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
          {result.answer.title}
        </h2>
        <p className="relative mt-1 text-lg text-muted">{result.answer.artist}</p>
        {(result.answer.releaseYear || youtubeViews) && (
          <dl aria-label="Song details" className="relative mx-auto mt-4 grid max-w-sm grid-cols-2 gap-2 text-left">
            {result.answer.releaseYear ? (
              <div className="rounded-xl border border-border bg-background/35 px-3 py-2.5">
                <dt className="text-[0.65rem] font-bold tracking-wider text-muted uppercase">Released</dt>
                <dd className="mt-0.5 font-display text-lg font-semibold tabular-nums">{result.answer.releaseYear}</dd>
              </div>
            ) : null}
            {youtubeViews ? (
              <div className="rounded-xl border border-border bg-background/35 px-3 py-2.5">
                <dt className="text-[0.65rem] font-bold tracking-wider text-muted uppercase">YouTube video views</dt>
                <dd
                  className="mt-0.5 font-display text-lg font-semibold tabular-nums"
                  title={`${youtubeViews.exact} YouTube video views`}
                >
                  {youtubeViews.compact}
                </dd>
              </div>
            ) : null}
          </dl>
        )}
        <p className="relative mt-5 font-display text-5xl font-semibold tracking-[-0.05em] text-score tabular-nums">
          {result.score}
          <span className="ml-1 text-base tracking-normal text-muted">/ 1,000</span>
        </p>
      </div>

      <div className="p-5 sm:p-7">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Cues", `${result.stemsRevealed}/${snapshot.puzzle.slots.length}`],
            ["Misses", String(result.wrongGuesses)],
            ["Hints", String(result.hintsUsed)],
            ["Streak", `${result.streak} ${result.streak === 1 ? "day" : "days"}`],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border border-border bg-background/35 px-3 py-3 text-center">
              <dt className="text-xs font-bold tracking-wider text-muted uppercase">{label}</dt>
              <dd className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-4 rounded-xl border border-border bg-background/35 px-4 py-3">
          <p className="text-xs font-bold tracking-wider text-muted uppercase">Score breakdown</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-5 gap-y-2 text-sm sm:grid-cols-4">
            {scoreBreakdown.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-2 sm:block">
                <dt className="text-muted">{label}</dt>
                <dd className="font-bold tabular-nums text-foreground sm:mt-0.5">{value > 0 ? value : value === 0 ? "—" : value}</dd>
              </div>
            ))}
          </dl>
          {!solved ? <p className="mt-2 text-xs text-muted">A failed attempt sets the final score to zero.</p> : null}
        </div>

        {typeof result.percentile === "number" && (
          <p className="mt-4 rounded-xl border border-info/25 bg-info/8 px-4 py-3 text-center text-sm text-info-foreground">
            You scored higher than <strong>{result.percentile}%</strong> of completed plays.
          </p>
        )}

        <pre className="mt-5 overflow-x-auto rounded-xl border border-border bg-background/55 p-4 font-sans text-sm leading-6 whitespace-pre-wrap text-muted">
          {result.shareText}
        </pre>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Button onClick={share}>
            {copied ? <Check aria-hidden="true" className="size-4" /> : <Share2 aria-hidden="true" className="size-4" />}
            {copied ? "Copied" : "Share result"}
          </Button>
          {result.answer.externalUrl ? (
            <Button asChild variant="outline">
              <a href={result.answer.externalUrl} target="_blank" rel="noreferrer">
                Open the source video
                <ExternalLink aria-hidden="true" className="size-4" />
              </a>
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link href="/practice">
                <RotateCcw aria-hidden="true" className="size-4" />
                Practice another
              </Link>
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
