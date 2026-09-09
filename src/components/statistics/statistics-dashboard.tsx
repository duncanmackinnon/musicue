"use client";

import Link from "next/link";
import * as Tabs from "@radix-ui/react-tabs";
import { BarChart3, CalendarDays, Disc3, Headphones, Layers3, LockKeyhole, Sparkles, Target, Trophy } from "lucide-react";

import { cn } from "@/lib/utils";
import { usePlayerStatistics, type CompletedGame } from "@/hooks/use-player-statistics";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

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
    <Card>
      <CardContent>
        <h3 className="font-display text-lg font-semibold">{title}</h3>
        <div className="mt-5 space-y-3">
          {labels.map((label, index) => (
            <div key={label} className="grid grid-cols-[3rem_1fr_2rem] items-center gap-3 text-sm">
              <span className="text-muted tabular-nums">{label}</span>
              <div className="h-2.5 overflow-hidden rounded-full bg-border" aria-hidden="true">
                <span
                  className={cn("block h-full min-w-[2px] rounded-full", accent === "score" ? "bg-score" : "bg-primary")}
                  style={{ width: `${(counts[index] / maximum) * 100}%` }}
                />
              </div>
              <span className="text-right font-bold tabular-nums">{counts[index]}</span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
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
    <Card>
      <CardContent>
        <h3 className="font-display text-lg font-semibold">{title}</h3>
        {rows.length ? (
          <ul className="mt-4 divide-y divide-border">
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
      </CardContent>
    </Card>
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
      <div className="py-10" aria-busy="true">
        <div className="h-10 w-64 animate-soft-pulse rounded-xl bg-border" />
        <div className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <div key={index} className="h-32 animate-soft-pulse rounded-2xl bg-surface" />)}</div>
      </div>
    );
  }

  if (games.length === 0) {
    return (
      <div className="mx-auto flex min-h-[70dvh] max-w-2xl items-center py-10">
        <Card className="w-full text-center">
          <CardContent className="py-12">
            <span className="mx-auto grid size-16 place-items-center rounded-2xl border border-primary/25 bg-primary/10 text-primary"><BarChart3 aria-hidden="true" className="size-8" /></span>
            <Badge variant="muted" className="mt-5">Your ears, your data</Badge>
            <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight">Your signal starts here.</h1>
            <p className="mx-auto mt-3 max-w-md leading-7 text-muted">Complete a daily or practice puzzle to unlock score patterns, cue distributions, and listening strengths.</p>
            <Button asChild size="lg" className="mt-7"><Link href="/play/today"><Headphones aria-hidden="true" className="size-5" />Play today</Link></Button>
            <p className="mt-6 inline-flex items-center gap-2 text-xs text-muted"><LockKeyhole aria-hidden="true" className="size-3.5" />History stays in this browser.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const metrics = [
    { label: "Games", value: games.length.toString(), detail: `${daily.length} daily`, icon: Disc3, color: "text-info" },
    { label: "Win rate", value: percent((wins.length / games.length) * 100), detail: `${wins.length} solved`, icon: Target, color: "text-primary" },
    { label: "Current streak", value: currentStreak.toString(), detail: `${longestStreak} longest`, icon: Sparkles, color: "text-score" },
    { label: "Average score", value: Math.round(average(games.map((game) => game.score))).toString(), detail: `${average(games.map((game) => game.stemsRevealed)).toFixed(1)} cues avg`, icon: Trophy, color: "text-score" },
  ];

  return (
    <div className="py-8 sm:py-12">
      <header className="flex flex-wrap items-end justify-between gap-5">
        <div className="max-w-2xl">
          <Badge variant="info"><BarChart3 aria-hidden="true" className="size-3.5" />Local listening history</Badge>
          <h1 className="mt-4 font-display text-4xl font-semibold tracking-[-0.05em] sm:text-5xl">Your ears, in numbers.</h1>
          <p className="mt-3 text-lg leading-8 text-muted">Patterns from completed games on this device. Nothing here needs an account.</p>
        </div>
        <p className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-2 text-xs font-bold text-muted"><LockKeyhole aria-hidden="true" className="size-3.5" />Stored only in this browser</p>
      </header>

      <section aria-label="Key statistics" className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(({ color, detail, icon: Icon, label, value }) => (
          <Card key={label}>
            <CardContent className="p-4 sm:p-5">
              <Icon aria-hidden="true" className={cn("size-5", color)} />
              <p className="mt-5 font-display text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{value}</p>
              <p className="mt-1 text-sm font-bold">{label}</p>
              <p className="mt-0.5 text-xs text-muted">{detail}</p>
            </CardContent>
          </Card>
        ))}
      </section>

      <Tabs.Root defaultValue="overview" className="mt-8">
        <Tabs.List aria-label="Statistics view" className="inline-flex min-h-12 rounded-xl border border-border bg-surface p-1">
          <Tabs.Trigger value="overview" className="min-h-10 rounded-lg px-4 text-sm font-bold text-muted data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">Overview</Tabs.Trigger>
          <Tabs.Trigger value="history" className="min-h-10 rounded-lg px-4 text-sm font-bold text-muted data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">Daily history</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="overview" className="mt-5 focus:outline-none">
          <div className="grid gap-5 lg:grid-cols-2">
            <Distribution title="Score distribution" labels={["0–199", "200–399", "400–599", "600–799", "800+"]} counts={scoreCounts} accent="score" />
            <Distribution title="Winning cue" labels={["Cue 1", "Cue 2", "Cue 3", "Cue 4", "Cue 5", "Cue 6"]} counts={cueCounts} />
            <PerformanceList title="Genre performance" rows={genreRows} />
            <PerformanceList title="Era performance" rows={decadeRows} />
          </div>
          <Card className="mt-5 bg-primary/[0.055]">
            <CardContent className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <Layers3 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
                <div><p className="font-bold">{firstCueWins} first-cue {firstCueWins === 1 ? "win" : "wins"}</p><p className="mt-0.5 text-sm text-muted">Solved before a second instrument joined the mix.</p></div>
              </div>
              <Button asChild variant="outline"><Link href="/practice">Train another round</Link></Button>
            </CardContent>
          </Card>
        </Tabs.Content>

        <Tabs.Content value="history" className="mt-5 focus:outline-none">
          <Card>
            <CardContent>
              <div className="flex items-center gap-3"><CalendarDays aria-hidden="true" className="size-5 text-primary" /><h2 className="font-display text-xl font-semibold">Recent daily signals</h2></div>
              {daily.length ? (
                <ol className="mt-5 divide-y divide-border">
                  {daily.slice(0, 14).map((game) => (
                    <li key={game.attemptId} className="grid min-h-16 grid-cols-[1fr_auto_auto] items-center gap-4 py-2 text-sm">
                      <div><p className="font-bold">Daily #{game.puzzleNumber}</p><time className="text-xs text-muted" dateTime={game.dateKey}>{game.dateKey}</time></div>
                      <span className="text-muted">{game.stemsRevealed} {game.stemsRevealed === 1 ? "cue" : "cues"}</span>
                      <span className={cn("font-display font-semibold tabular-nums", game.solved ? "text-score" : "text-muted")}>{game.score}</span>
                    </li>
                  ))}
                </ol>
              ) : <p className="mt-5 text-muted">Your practice plays are logged. Finish a daily signal to begin this calendar.</p>}
            </CardContent>
          </Card>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
