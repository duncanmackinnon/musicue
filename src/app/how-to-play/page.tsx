import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "How to play",
  description: "Learn how cues, scoring, hints, and daily streaks work in MusiCue.",
};

const steps = [
  {
    title: "Listen",
    text: "The puzzle starts with one instrument. Replay or pause it as often as you like.",
  },
  {
    title: "Guess",
    text: "Search for the song and choose the matching title and artist.",
  },
  {
    title: "Reveal",
    text: "Need more context? Add the next instrument. The full mix restarts from the beginning.",
  },
  {
    title: "Solve",
    text: "Name the song before the final layer to keep as much of the 1,000-point score as possible.",
  },
] as const;

const scoring = [
  ["Reveal the next layer", "−125"],
  ["Wrong guess", "−50, then −125 for the next layer"],
  ["Hint", "−75 by default"],
  ["Replay or pause", "Free"],
] as const;

export default function HowToPlayPage() {
  return (
    <div className="mx-auto max-w-3xl py-12 sm:py-16">
      <header className="max-w-2xl">
        <p className="text-sm font-bold text-primary">How to play</p>
        <h1 className="text-balance mt-4 font-display text-4xl font-semibold tracking-[-0.045em] sm:text-5xl">
          Listen. Guess. Reveal only what you need.
        </h1>
        <p className="mt-5 text-lg leading-8 text-muted">
          Each layer adds one instrument to the same synchronized arrangement.
        </p>
        <Button asChild size="lg" className="mt-7">
          <Link href="/play/today">Play today</Link>
        </Button>
      </header>

      <section aria-labelledby="basics-title" className="mt-14">
        <h2 id="basics-title" className="font-display text-2xl font-semibold tracking-tight">
          The basics
        </h2>
        <ol className="mt-5 border-y border-border">
          {steps.map(({ text, title }, index) => (
            <li
              key={title}
              className="grid grid-cols-[2rem_1fr] gap-4 border-b border-border py-5 last:border-b-0 sm:grid-cols-[2.5rem_8rem_1fr]"
            >
              <span className="font-display text-sm font-semibold tabular-nums text-muted">
                {String(index + 1).padStart(2, "0")}
              </span>
              <h3 className="font-display font-semibold">{title}</h3>
              <p className="col-start-2 text-sm leading-6 text-muted sm:col-start-3">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="scoring-title" className="mt-14">
        <h2 id="scoring-title" className="font-display text-2xl font-semibold tracking-tight">
          Scoring
        </h2>
        <p className="mt-3 leading-7 text-muted">
          You start with 1,000 points. Only guesses, reveals, and hints change your score.
        </p>
        <div className="mt-5 overflow-hidden rounded-[var(--radius-card)] border border-border">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-bold">Action</th>
                <th scope="col" className="px-4 py-3 text-right font-bold">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {scoring.map(([action, cost]) => (
                <tr key={action}>
                  <th scope="row" className="px-4 py-3 font-normal text-foreground">{action}</th>
                  <td className="px-4 py-3 text-right font-bold tabular-nums text-score">{cost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-sm leading-6 text-muted">
          A solved puzzle is worth at least 100 points. Giving up or missing the final layer scores zero.
        </p>
      </section>

      <section aria-labelledby="progress-title" className="mt-14 border-t border-border pt-8">
        <h2 id="progress-title" className="font-display text-xl font-semibold">Your progress stays on this device</h2>
        <p className="mt-2 max-w-2xl leading-7 text-muted">
          No account is required. This browser restores today’s attempt after a refresh and keeps your personal statistics locally.
        </p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Button asChild><Link href="/play/today">Play daily</Link></Button>
          <Button asChild variant="outline"><Link href="/practice">Practice</Link></Button>
        </div>
      </section>
    </div>
  );
}
