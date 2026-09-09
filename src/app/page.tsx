import type { Metadata } from "next";
import Link from "next/link";

import { Countdown } from "@/components/home/countdown";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Guess the song",
};

export default function Home() {
  return (
    <div className="mx-auto max-w-4xl py-12 sm:py-20 lg:py-24">
      <section className="max-w-3xl" aria-labelledby="home-title">
        <p className="flex items-center gap-2 text-sm font-bold text-primary">
          <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
          Daily music puzzle
        </p>
        <h1
          id="home-title"
          className="text-balance mt-5 max-w-3xl font-display text-[clamp(2.75rem,8vw,5.25rem)] leading-[1.02] font-semibold tracking-[-0.06em]"
        >
          Guess the song, one layer at a time.
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-8 text-muted">
          Listen to the first instrument. Name the song early, or reveal another part of the mix.
        </p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          <Button asChild size="lg" className="sm:min-w-44">
            <Link href="/play/today">Play today</Link>
          </Button>
          <Button asChild variant="ghost" size="lg">
            <Link href="/how-to-play">How to play</Link>
          </Button>
        </div>

        <p className="mt-6 text-sm text-muted">
          Next puzzle in <Countdown compact />
        </p>
      </section>

    </div>
  );
}
