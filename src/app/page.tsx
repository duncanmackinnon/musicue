import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CalendarDays,
  ChartNoAxesColumnIncreasing,
  Disc3,
  Headphones,
  LibraryBig,
  Radio,
  Sparkles,
  UsersRound,
} from "lucide-react";

import { Countdown } from "@/components/home/countdown";
import { SignalMark } from "@/components/brand/signal-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Hear the clues",
};

const quickLinks = [
  {
    href: "/practice",
    icon: Disc3,
    eyebrow: "Your tempo",
    title: "Practice stage",
    description: "Pick an era, genre, or difficulty. No streak pressure.",
    accent: "text-info",
  },
  {
    href: "/packs",
    icon: LibraryBig,
    eyebrow: "Curated sets",
    title: "Puzzle packs",
    description: "Play themed runs in order and track every solved cue.",
    accent: "text-score",
  },
  {
    href: "/party",
    icon: UsersRound,
    eyebrow: "2–6 teams",
    title: "Pass the mic",
    description: "Turn one screen into a local buzzer night with friends.",
    accent: "text-primary",
  },
] as const;

function HeroSignal() {
  const bars = [34, 57, 78, 46, 88, 63, 40, 72, 52, 82, 60, 36];
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[25rem]" aria-hidden="true">
      <div className="absolute inset-[7%] rounded-full border border-primary/10 bg-primary/[0.035] shadow-[0_0_90px_rgb(79_225_176_/_12%)]" />
      <svg viewBox="0 0 400 400" className="absolute inset-0 size-full -rotate-[16deg]">
        <circle cx="200" cy="200" r="166" fill="none" stroke="#2a3750" strokeWidth="3" strokeDasharray="85 22" />
        <circle cx="200" cy="200" r="142" fill="none" stroke="#4fe1b0" strokeOpacity=".58" strokeWidth="4" strokeDasharray="160 732" strokeLinecap="round" />
        <circle cx="200" cy="200" r="116" fill="none" stroke="#6de7ff" strokeOpacity=".14" strokeWidth="1.5" />
      </svg>
      <div className="absolute inset-[28%] flex items-center justify-center rounded-full border border-primary/25 bg-background/75 shadow-[0_0_60px_rgb(79_225_176_/_16%)] backdrop-blur-sm">
        <div className="flex h-24 items-center gap-1.5">
          {bars.map((height, index) => (
            <span
              key={index}
              className="w-1.5 rounded-full bg-primary"
              style={{ height: `${height}%`, opacity: 0.42 + (index % 4) * 0.16 }}
            />
          ))}
        </div>
      </div>
      <span className="absolute top-[12%] left-[16%] rounded-full border border-border bg-background/80 px-3 py-1.5 text-xs font-bold text-muted backdrop-blur">
        01 · Rhythm
      </span>
      <span className="absolute right-[7%] bottom-[18%] rounded-full border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary backdrop-blur">
        Cue live
      </span>
    </div>
  );
}

export default function Home() {
  return (
    <div className="py-8 sm:py-12 lg:py-16">
      <section className="noise-overlay relative overflow-hidden rounded-[var(--radius-hero)] border border-border bg-surface/70 shadow-[var(--shadow-stage)]">
        <div className="stage-grid absolute inset-0" aria-hidden="true" />
        <div className="relative grid min-h-[33rem] items-center gap-4 px-5 py-8 sm:px-9 lg:grid-cols-[1.05fr_0.95fr] lg:px-14 lg:py-12">
          <div className="relative z-10 max-w-2xl">
            <Badge>
              <Radio aria-hidden="true" className="size-3.5" />
              Today’s signal is live
            </Badge>
            <h1 className="text-balance mt-5 font-display text-[clamp(2.55rem,9vw,5.4rem)] leading-[0.98] font-semibold tracking-[-0.065em]">
              Hear the song
              <span className="block text-primary">come into focus.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-8 text-muted sm:text-xl">
              One instrument starts the mix. Guess early, or reveal another layer and listen again.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button asChild size="lg" className="sm:min-w-48">
                <Link href="/play/today">
                  <Headphones aria-hidden="true" className="size-5" />
                  Play today
                </Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link href="/how-to-play">
                  How it works
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </Button>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-muted">
              <span className="inline-flex items-center gap-2">
                <CalendarDays aria-hidden="true" className="size-4 text-score" />
                Next cue <Countdown compact />
              </span>
              <span className="inline-flex items-center gap-2">
                <Sparkles aria-hidden="true" className="size-4 text-info" />
                Fresh puzzle daily
              </span>
            </div>
          </div>
          <HeroSignal />
        </div>
      </section>

      <section aria-labelledby="choose-stage" className="mt-12">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-sm font-bold tracking-[0.15em] text-primary uppercase">Keep listening</p>
            <h2 id="choose-stage" className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
              Choose your stage
            </h2>
          </div>
          <Button asChild variant="ghost" className="hidden sm:inline-flex">
            <Link href="/statistics">
              <ChartNoAxesColumnIncreasing aria-hidden="true" className="size-4" />
              Your stats
            </Link>
          </Button>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-3">
          {quickLinks.map(({ accent, description, eyebrow, href, icon: Icon, title }) => (
            <Link key={href} href={href} className="group rounded-[var(--radius-card)] focus:outline-none">
              <Card className="h-full transition-[border-color,transform,background-color] duration-[180ms] group-hover:-translate-y-1 group-hover:border-border-strong group-hover:bg-raised/85 group-focus-visible:outline-3 group-focus-visible:outline-focus group-focus-visible:outline-offset-3">
                <CardContent>
                  <div className="flex items-start justify-between gap-4">
                    <span className="grid size-11 place-items-center rounded-xl border border-border bg-background/45">
                      <Icon aria-hidden="true" className={`size-5 ${accent}`} />
                    </span>
                    <ArrowRight aria-hidden="true" className="size-5 text-muted transition-transform group-hover:translate-x-1" />
                  </div>
                  <p className="mt-6 text-xs font-bold tracking-[0.14em] text-muted uppercase">{eyebrow}</p>
                  <h3 className="mt-1 font-display text-xl font-semibold tracking-tight">{title}</h3>
                  <p className="mt-2 leading-6 text-muted">{description}</p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </section>

      <section className="mt-12 flex flex-col items-center justify-between gap-5 rounded-[var(--radius-card)] border border-border bg-soft px-5 py-6 text-center sm:flex-row sm:text-left">
        <div className="flex items-center gap-4">
          <SignalMark className="size-10 text-primary" />
          <div>
            <h2 className="font-display font-semibold">Made for curious ears</h2>
            <p className="mt-0.5 text-sm text-muted">Keyboard friendly, reduced-motion ready, and no account required.</p>
          </div>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href="/how-to-play">Read the field guide</Link>
        </Button>
      </section>
    </div>
  );
}
