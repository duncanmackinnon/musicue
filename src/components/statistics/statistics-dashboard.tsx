"use client";

import Link from "next/link";
import * as Tabs from "@radix-ui/react-tabs";

import { cn } from "@/lib/utils";
import { usePlayerStatistics, type CompletedGame } from "@/hooks/use-player-statistics";
import { Button } from "@/components/ui/button";

function average(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function percent(value: number) {
  return `${Math.round(value)}%`;
}

function Distribution({
  title,
  labels,
  counts,
  accent = "primary",
}: {
  title: string;
  labels: string[];
  counts: number[];
  accent?: "primary" | "score";
}) {
  const maximum = Math.max(1, ...counts);
  return (
    <section className="border-t border-border pt-5">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <div className="mt-5 space-y-3">
        {labels.map((label, index) => (
          <div key={label} className="grid grid-cols-[3rem_1fr_2rem] items-center gap-3 text-sm">
            <span className="text-muted tabular-nums">{label}</span>
            <div className="h-2 overflow-hidden rounded-full bg-border" aria-hidden="true">
              <span
                className={cn("block h-full min-w-[2px] rounded-full", accent === "score" ? "bg-score" : "bg-primary")}
                style={{ width: `${(counts[index] / maximum) * 100}%` }}
              />
            </div>
            <span className="text-right font-bold tabular-nums">{counts[index]}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function groupPerformance(games: CompletedGame[], key: "genre" | "decade") {
  const groups = new Map<string, { games: number; wins: number; totalScore: number }>();
  for (const game of games) {
    const raw = game[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const label = key === "decade" ? `${raw}s` : String(raw);
    const current = groups.get(label) ?? { games: 0, wins: 0, totalScore: 0 };
    current.games += 1;
    current.wins += game.solved ? 1 : 0;
    current.totalScore += game.score;
    groups.set(label, current);
  }
  return [...groups.entries()].sort((a, b) => b[1].games - a[1].games).slice(0, 6);
}

function PerformanceList({ title, rows }: { title: string; rows: ReturnType<typeof groupPerformance> }) {
  return (
    <section className="border-t border-border pt-5">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      {rows.length ? (
        <ul className="mt-3 divide-y divide-border">
          {rows.map(([label, value]) => (
            <li key={label} className="flex min-h-14 items-center justify-between gap-4 py-2">
              <div>
                <p className="font-bold">{label}</p>
                <p className="text-xs text-muted">{value.games} {value.games === 1 ? "game" : "games"}</p>
              </div>
              <div className="text-right">
                <p className="font-display font-semibold text-primary tabular-nums">{percent((value.wins / value.games) * 100)}</p>
                <p className="text-xs text-muted">{Math.round(value.totalScore / value.games)} avg</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm leading-6 text-muted">More completed games will reveal this breakdown.</p>
      )}
    </section>
  );
}

export function StatisticsDashboard() {
  const { games, loading } = usePlayerStatistics();
  const daily = games.filter((game) => game.mode === "DAILY");
  const wins = games.filter((game) => game.solved);
  const currentStreak = daily[0]?.streak ?? 0;
  const longestStreak = Math.max(0, ...daily.map((game) => game.streak));
  const firstCueWins = wins.filter((game) => game.stemsRevealed === 1).length;
  const scoreCounts = [0, 0, 0, 0, 0];
  for (const game of games) scoreCounts[Math.min(4, Math.floor(game.score / 200))] += 1;
  const cueCounts = Array.from({ length: 6 }, (_, index) => wins.filter((game) => game.stemsRevealed === index + 1).length);
  const genreRows = groupPerformance(games, "genre");
  const decadeRows = groupPerformance(games, "decade");

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl py-10" aria-busy="true" aria-label="Loading statistics">
        <div className="h-8 w-40 animate-soft-pulse rounded bg-border" />
        <div className="mt-4 h-5 w-72 max-w-full animate-soft-pulse rounded bg-border" />
        <div className="mt-8 h-24 animate-soft-pulse border-y border-border bg-surface" />
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="mx-auto max-w-xl py-16 sm:py-24">
        <h1 className="font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">Your stats</h1>
        <p className="mt-3 leading-7 text-muted">Complete a daily or practice puzzle to see your scores and listening patterns.</p>
        <Button asChild size="lg" className="mt-7"><Link href="/play/today">Play today</Link></Button>
        <p className="mt-5 text-sm text-muted">History stays in this browser.</p>
      </div>
    );
  }

  const metrics = [
    { label: "Games", value: games.length.toString(), detail: `${daily.length} daily` },
    { label: "Win rate", value: percent((wins.length / games.length) * 100), detail: `${wins.length} solved` },
    { label: "Current streak", value: currentStreak.toString(), detail: `${longestStreak} longest` },
    { label: "Average score", value: Math.round(average(games.map((game) => game.score))).toString(), detail: `${average(games.map((game) => game.stemsRevealed)).toFixed(1)} cues avg` },
  ];

  return (
    <div className="mx-auto max-w-5xl py-8 sm:py-12">
      <header className="max-w-xl">
        <h1 className="font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">Your stats</h1>
        <p className="mt-2 leading-7 text-muted">Games completed on this device. Stored only in this browser.</p>
      </header>

      <dl aria-label="Key statistics" className="mt-8 grid grid-cols-2 gap-px border-y border-border bg-border lg:grid-cols-4">
        {metrics.map(({ detail, label, value }) => (
          <div key={label} className="bg-background px-4 py-5 first:pl-0 lg:px-5 lg:first:pl-0 lg:last:pr-0">
            <dt className="text-sm font-bold">{label}</dt>
            <dd className="mt-2 font-display text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
            <dd className="mt-0.5 text-xs text-muted">{detail}</dd>
          </div>
        ))}
      </dl>

      <Tabs.Root defaultValue="overview" className="mt-8">
        <Tabs.List aria-label="Statistics view" className="flex min-h-12 border-b border-border">
          <Tabs.Trigger value="overview" className="min-h-12 border-b-2 border-transparent px-4 text-sm font-bold text-muted data-[state=active]:border-primary data-[state=active]:text-foreground">Overview</Tabs.Trigger>
          <Tabs.Trigger value="history" className="min-h-12 border-b-2 border-transparent px-4 text-sm font-bold text-muted data-[state=active]:border-primary data-[state=active]:text-foreground">Daily history</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="overview" className="mt-7 focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3">
          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
            <Distribution title="Score distribution" labels={["0–199", "200–399", "400–599", "600–799", "800+"]} counts={scoreCounts} accent="score" />
            <Distribution title="Winning cue" labels={["Cue 1", "Cue 2", "Cue 3", "Cue 4", "Cue 5", "Cue 6"]} counts={cueCounts} />
            <PerformanceList title="Genre performance" rows={genreRows} />
            <PerformanceList title="Era performance" rows={decadeRows} />
          </div>
          <div className="mt-8 flex flex-col justify-between gap-4 border-y border-border py-4 sm:flex-row sm:items-center">
            <div><p className="font-bold">{firstCueWins} first-cue {firstCueWins === 1 ? "win" : "wins"}</p><p className="mt-0.5 text-sm text-muted">Solved before a second instrument joined.</p></div>
            <Button asChild variant="ghost"><Link href="/practice">Practice again</Link></Button>
          </div>
        </Tabs.Content>

        <Tabs.Content value="history" className="mt-7 focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3">
          <section aria-labelledby="daily-history-title" className="border-t border-border pt-5">
            <h2 id="daily-history-title" className="font-display text-xl font-semibold">Recent daily games</h2>
            {daily.length ? (
              <ol className="mt-4 divide-y divide-border border-b border-border">
                {daily.slice(0, 14).map((game) => (
                  <li key={game.attemptId} className="grid min-h-16 grid-cols-[1fr_auto_auto] items-center gap-4 py-2 text-sm">
                    <div><p className="font-bold">Daily #{game.puzzleNumber}</p><time className="text-xs text-muted" dateTime={game.dateKey}>{game.dateKey}</time></div>
                    <span className="text-muted">{game.stemsRevealed} {game.stemsRevealed === 1 ? "cue" : "cues"}</span>
                    <span className={cn("font-display font-semibold tabular-nums", game.solved ? "text-score" : "text-muted")}>{game.score}</span>
                  </li>
                ))}
              </ol>
            ) : <p className="mt-4 text-muted">Your practice plays are logged. Finish a daily game to begin this history.</p>}
          </section>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
