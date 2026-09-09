import type { Metadata } from "next";
import Link from "next/link";
import { Ear, Headphones, Layers3, Lightbulb, RotateCcw, Search, ShieldCheck, SkipForward, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "How to play",
  description: "Learn how cues, scoring, hints, and daily streaks work in MusiCue.",
};

const steps = [
  { icon: Headphones, number: "01", title: "Play the first cue", text: "Every puzzle opens with one instrument. Replay or pause as often as you like." },
  { icon: Search, number: "02", title: "Name the song", text: "Search the catalogue or type an exact title. Selecting a result handles ambiguous names." },
  { icon: Layers3, number: "03", title: "Bring in a layer", text: "If you need more context, reveal the next instrument and restart the mix from the beginning." },
  { icon: Sparkles, number: "04", title: "Find the signal", text: "Solve as early as you can, then share a spoiler-safe score with friends." },
] as const;

export default function HowToPlayPage() {
  return (
    <div className="py-8 sm:py-12">
      <header className="mx-auto max-w-3xl text-center">
        <Badge><Ear aria-hidden="true" className="size-3.5" />Field guide</Badge>
        <h1 className="text-balance mt-4 font-display text-4xl font-semibold tracking-[-0.055em] sm:text-6xl">Listen close. Reveal only what you need.</h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg leading-8 text-muted">MusiCue is a progressive arrangement game: each cue adds one instrument to the same synchronized performance.</p>
        <Button asChild size="lg" className="mt-7"><Link href="/play/today"><Headphones aria-hidden="true" className="size-5" />Play today</Link></Button>
      </header>

      <section aria-labelledby="four-beats" className="mt-14">
        <h2 id="four-beats" className="text-center font-display text-2xl font-semibold">Four beats to play</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map(({ icon: Icon, number, text, title }) => (
            <Card key={number}>
              <CardContent>
                <div className="flex items-center justify-between"><span className="grid size-11 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary"><Icon aria-hidden="true" className="size-5" /></span><span className="font-display text-sm font-semibold text-muted">{number}</span></div>
                <h3 className="mt-5 font-display text-lg font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{text}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-12 grid gap-5 lg:grid-cols-[1fr_0.78fr]">
        <Card aria-labelledby="score-title" className="overflow-hidden">
          <CardContent>
            <p className="text-xs font-bold tracking-[0.14em] text-score uppercase">Start at 1,000</p>
            <h2 id="score-title" className="mt-1 font-display text-2xl font-semibold">Score only moves when the puzzle does.</h2>
            <div className="mt-6 overflow-hidden rounded-xl border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-background/55 text-muted"><tr><th className="px-4 py-3 font-bold">Action</th><th className="px-4 py-3 text-right font-bold">Cost</th></tr></thead>
                <tbody className="divide-y divide-border">
                  <tr><td className="px-4 py-3"><span className="inline-flex items-center gap-2 font-bold"><SkipForward aria-hidden="true" className="size-4 text-primary" />Reveal next cue</span></td><td className="px-4 py-3 text-right font-bold text-score tabular-nums">−125</td></tr>
                  <tr><td className="px-4 py-3"><span className="inline-flex items-center gap-2 font-bold"><Search aria-hidden="true" className="size-4 text-danger" />Wrong answer</span></td><td className="px-4 py-3 text-right font-bold text-score tabular-nums">−50 + cue</td></tr>
                  <tr><td className="px-4 py-3"><span className="inline-flex items-center gap-2 font-bold"><Lightbulb aria-hidden="true" className="size-4 text-info" />Hint</span></td><td className="px-4 py-3 text-right font-bold text-score tabular-nums">−75 default</td></tr>
                  <tr><td className="px-4 py-3"><span className="inline-flex items-center gap-2 font-bold"><RotateCcw aria-hidden="true" className="size-4 text-muted" />Replay or pause</span></td><td className="px-4 py-3 text-right font-bold text-primary">Free</td></tr>
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm leading-6 text-muted">Solved scores never fall below 100. Giving up or missing on the final cue ends the puzzle at zero.</p>
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card className="bg-primary/[0.055]">
            <CardContent>
              <ShieldCheck aria-hidden="true" className="size-6 text-primary" />
              <h2 className="mt-4 font-display text-xl font-semibold">No account, no reset tricks</h2>
              <p className="mt-2 leading-6 text-muted">An anonymous browser session restores today’s attempt after refresh. Your statistics stay locally on your device.</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <h2 className="font-display text-xl font-semibold">Built for every listener</h2>
              <ul className="mt-3 space-y-2 text-sm leading-6 text-muted">
                <li>• Every cue state has a text label and icon.</li>
                <li>• The answer search works by keyboard.</li>
                <li>• Live regions announce score and layer changes.</li>
                <li>• Reduced motion and stronger contrast live in Settings.</li>
              </ul>
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="mt-12 rounded-[var(--radius-hero)] border border-info/20 bg-info/[0.055] px-5 py-8 text-center sm:px-10">
        <h2 className="font-display text-2xl font-semibold">One fresh daily signal. Unlimited practice.</h2>
        <p className="mx-auto mt-2 max-w-xl leading-7 text-muted">Daily puzzles shape your streak; practice and packs are your no-pressure listening room.</p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row"><Button asChild><Link href="/play/today">Play daily</Link></Button><Button asChild variant="outline"><Link href="/practice">Open practice</Link></Button></div>
      </section>
    </div>
  );
}
