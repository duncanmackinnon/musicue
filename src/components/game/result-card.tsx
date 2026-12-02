"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, RotateCcw, Share2 } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import { formatScore } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export function ResultCard({ snapshot }: { snapshot: AttemptSnapshot }) {
  const result = snapshot.result;
  const [copied, setCopied] = useState(false);
  if (!result) return null;

  const solved = snapshot.status === "SOLVED";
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
    <section aria-labelledby="result-title">
      <div className="flex items-center gap-4">
        {result.answer.artworkUrl ? (
          // Private artwork is served through an expiring same-origin grant.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={result.answer.artworkUrl}
            alt={`${result.answer.title} cover artwork`}
            width={64}
            height={64}
            referrerPolicy="no-referrer"
            className="hidden size-16 shrink-0 rounded-lg border border-border object-cover sm:block"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-primary">{solved ? "Correct" : "Answer"}</p>
          <h2 id="result-title" className="mt-1 font-display text-2xl leading-tight font-semibold tracking-tight sm:text-[1.75rem]">
            {result.answer.title}
          </h2>
          <p className="mt-1 text-sm text-muted">{result.answer.artist}</p>
        </div>
        <p className="shrink-0 text-right font-display text-3xl font-semibold text-score tabular-nums">
          {formatScore(result.score)}<span className="mt-1 block text-[0.8125rem] font-normal text-muted">/ {formatScore(snapshot.puzzle.scoring.base)}</span>
        </p>
      </div>
      <p className="mt-3 text-sm leading-6 text-muted">{summary.join(" · ")}</p>

      {typeof result.percentile === "number" ? (
        <p className="mt-2 text-sm text-muted">Higher than <strong className="text-foreground">{result.percentile}%</strong> of completed plays</p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="outline" onClick={share}>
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

      <details className="mt-3">
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-muted hover:text-foreground">Score and share details</summary>
        <dl className="grid grid-cols-2 gap-x-5 gap-y-2 py-3 text-sm">
          {scoreBreakdown.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="text-muted">{label}</dt>
              <dd className="font-bold tabular-nums">{value}</dd>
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
