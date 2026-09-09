"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, RotateCcw, Share2 } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import { Button } from "@/components/ui/button";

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
        // The share text remains available below if clipboard access is blocked.
      }
    }
  };

  const summary = [
    `${result.stemsRevealed}/${snapshot.puzzle.slots.length} cues`,
    `${result.wrongGuesses} ${result.wrongGuesses === 1 ? "miss" : "misses"}`,
    `${result.hintsUsed} ${result.hintsUsed === 1 ? "hint" : "hints"}`,
    ...(snapshot.mode === "DAILY" ? [`${result.streak}-day streak`] : []),
  ];

  return (
    <section aria-labelledby="result-title" className="border-b border-border pb-6 text-center">
      {result.answer.artworkUrl ? (
        // Private artwork is served through an expiring same-origin grant.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={result.answer.artworkUrl}
          alt={`${result.answer.title} cover artwork`}
          referrerPolicy="no-referrer"
          className="mx-auto size-20 rounded-xl border border-border object-cover"
        />
      ) : null}

      <p className="mt-3 text-sm font-bold text-primary">{solved ? "Correct" : "Answer"}</p>
      <h2 id="result-title" className="mt-1 font-display text-3xl font-semibold tracking-tight">
        {result.answer.title}
      </h2>
      <p className="mt-1 text-base text-muted">{result.answer.artist}</p>

      {(result.answer.releaseYear || youtubeViews) && (
        <dl aria-label="Song details" className="mt-2 flex flex-wrap items-center justify-center gap-x-2 text-sm text-muted">
          {result.answer.releaseYear ? (
            <div className="inline-flex gap-1">
              <dt>Released</dt>
              <dd>{result.answer.releaseYear}</dd>
            </div>
          ) : null}
          {result.answer.releaseYear && youtubeViews ? <span aria-hidden="true">·</span> : null}
          {youtubeViews ? (
            <div className="inline-flex gap-1">
              <dt>YouTube video views</dt>
              <dd title={`${youtubeViews.exact} YouTube video views`}>
                {youtubeViews.compact}
              </dd>
            </div>
          ) : null}
        </dl>
      )}

      <p className="mt-4 font-display text-4xl font-semibold text-score tabular-nums">
        {result.score}<span className="ml-1 text-sm font-normal text-muted">/ 1,000</span>
      </p>
      <p className="mt-2 text-sm text-muted">{summary.join(" · ")}</p>

      {typeof result.percentile === "number" ? (
        <p className="mt-2 text-sm text-muted">Higher than <strong className="text-foreground">{result.percentile}%</strong> of completed plays</p>
      ) : null}

      <div className="mx-auto mt-5 grid max-w-md gap-2 sm:grid-cols-2">
        <Button onClick={share}>
          {copied ? <Check aria-hidden="true" className="size-4" /> : <Share2 aria-hidden="true" className="size-4" />}
          {copied ? "Copied" : "Share result"}
        </Button>
        {result.answer.externalUrl ? (
          <Button asChild variant="outline">
            <a href={result.answer.externalUrl} target="_blank" rel="noreferrer">
              Source video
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

      <details className="mx-auto mt-4 max-w-md border-t border-border pt-3 text-left">
        <summary className="flex min-h-12 cursor-pointer items-center py-2 text-sm font-bold text-muted">Score and share details</summary>
        <dl className="grid grid-cols-2 gap-x-5 gap-y-2 py-3 text-sm">
          {scoreBreakdown.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="text-muted">{label}</dt>
              <dd className="font-bold tabular-nums">{value > 0 ? value : value === 0 ? "—" : value}</dd>
            </div>
          ))}
        </dl>
        <pre className="overflow-x-auto rounded-lg border border-border bg-background p-3 font-sans text-sm leading-6 whitespace-pre-wrap text-muted">
          {result.shareText}
        </pre>
      </details>
    </section>
  );
}
