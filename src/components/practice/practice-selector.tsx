"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Disc3, Headphones, History, Layers3, LoaderCircle, SlidersHorizontal, Sparkles } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import type { PublicPackCatalogue, PublicPackSummary } from "@/types/packs";
import { tagAttemptWithPack, usePlayerStatistics } from "@/hooks/use-player-statistics";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type Filters = {
  genre: string;
  decade: string;
  difficulty: string;
  instrumentCount: string;
  completion: string;
  packSlug: string;
};

const options = {
  genre: [
    ["", "All genres"],
    ["Classical", "Classical"],
    ["Folk", "Traditional & folk"],
    ["Ragtime", "Ragtime"],
    ["Traditional", "Traditional"],
  ],
  decade: [
    ["", "Any decade"],
    ["1580", "1580s"],
    ["1760", "1760s"],
    ["1780", "1780s"],
    ["1820", "1820s"],
    ["1900", "1900s"],
  ],
  difficulty: [
    ["", "Any difficulty"],
    ["EASY", "Easy"],
    ["MEDIUM", "Medium"],
    ["HARD", "Hard"],
  ],
  instrumentCount: [
    ["", "Any layer count"],
    ["2", "2 instruments"],
    ["3", "3 instruments"],
    ["4", "4 instruments"],
    ["5", "5 instruments"],
    ["6", "6 instruments"],
  ],
  completion: [
    ["ALL", "Any completion"],
    ["UNPLAYED", "Unplayed"],
    ["COMPLETED", "Completed"],
  ],
} as const;

type PackCatalogueState = {
  status: "loading" | "ready" | "error";
  packs: PublicPackSummary[];
};

type ApiErrorPayload = { error?: { message?: string } };

function FilterSelect({
  label,
  name,
  value,
  values,
  onChange,
}: {
  label: string;
  name: keyof Filters;
  value: string;
  values: readonly (readonly [string, string])[];
  onChange: (name: keyof Filters, value: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-bold">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(name, event.target.value)}
        className="h-12 w-full appearance-none rounded-xl border border-border-strong bg-background/60 px-3.5 font-bold text-foreground focus:border-focus focus:outline-none"
      >
        {values.map(([optionValue, optionLabel]) => (
          <option key={optionValue || "all"} value={optionValue}>{optionLabel}</option>
        ))}
      </select>
    </label>
  );
}

export function PracticeSelector() {
  const router = useRouter();
  const { games } = usePlayerStatistics();
  const [filters, setFilters] = useState<Filters>({
    genre: "",
    decade: "",
    difficulty: "",
    instrumentCount: "",
    completion: "ALL",
    packSlug: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [packCatalogue, setPackCatalogue] = useState<PackCatalogueState>({
    status: "loading",
    packs: [],
  });

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/packs", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => null)) as PublicPackCatalogue | ApiErrorPayload | null;
        if (!response.ok || !payload || !("packs" in payload) || !Array.isArray(payload.packs)) {
          throw new Error("Published packs could not be loaded.");
        }
        setPackCatalogue({ status: "ready", packs: payload.packs });
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setPackCatalogue({ status: "error", packs: [] });
      });
    return () => controller.abort();
  }, []);

  const practiceGames = useMemo(() => games.filter((game) => game.mode === "PRACTICE"), [games]);
  const packOptions = useMemo<readonly (readonly [string, string])[]>(() => [
    ["", "Any pack"],
    ...packCatalogue.packs.map((pack) => [pack.slug, pack.title] as const),
  ], [packCatalogue.packs]);
  const activeFilterCount = Object.entries(filters).filter(([name, value]) => Boolean(value) && !(name === "completion" && value === "ALL")).length;

  const updateFilter = (name: keyof Filters, value: string) => {
    setFilters((current) => ({ ...current, [name]: value }));
  };

  const start = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/practice/select", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(filters.genre ? { genre: filters.genre } : {}),
          ...(filters.decade ? { decade: Number(filters.decade) } : {}),
          ...(filters.difficulty ? { difficulty: filters.difficulty } : {}),
          ...(filters.instrumentCount ? { instrumentCount: Number(filters.instrumentCount) } : {}),
          ...(filters.completion !== "ALL" ? { completion: filters.completion } : {}),
          ...(filters.packSlug ? { packSlug: filters.packSlug } : {}),
        }),
      });
      const payload = (await response.json().catch(() => null)) as AttemptSnapshot | { error?: { message?: string } } | null;
      if (!response.ok || !payload || !("id" in payload)) {
        const message = payload && "error" in payload ? payload.error?.message : undefined;
        throw new Error(message ?? "No matching practice mix is available yet.");
      }
      if (filters.packSlug) tagAttemptWithPack(payload.id, filters.packSlug);
      router.push(`/play/practice/${encodeURIComponent(payload.id)}`);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "Practice could not start. Please try again.");
      setLoading(false);
    }
  };

  return (
    <div className="py-8 sm:py-12">
      <header className="max-w-2xl">
        <Badge variant="info">
          <Disc3 aria-hidden="true" className="size-3.5" />
          No streak pressure
        </Badge>
        <h1 className="text-balance mt-4 font-display text-4xl font-semibold tracking-[-0.05em] sm:text-5xl">Tune your ears.</h1>
        <p className="mt-3 text-lg leading-8 text-muted">Choose a lane or leave every filter open for a surprise. Practice plays never change your daily streak.</p>
      </header>

      <div className="mt-8 grid items-start gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(20rem,0.9fr)]">
        <Card className="border-border-strong">
          <CardContent>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold tracking-[0.14em] text-primary uppercase">Mix finder</p>
                <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">Build a practice round</h2>
              </div>
              <span className="grid size-11 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
                <SlidersHorizontal aria-hidden="true" className="size-5" />
              </span>
            </div>

            <div className="mt-7 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <FilterSelect label="Genre" name="genre" value={filters.genre} values={options.genre} onChange={updateFilter} />
              <FilterSelect label="Decade" name="decade" value={filters.decade} values={options.decade} onChange={updateFilter} />
              <FilterSelect label="Difficulty" name="difficulty" value={filters.difficulty} values={options.difficulty} onChange={updateFilter} />
              <FilterSelect label="Instrument count" name="instrumentCount" value={filters.instrumentCount} values={options.instrumentCount} onChange={updateFilter} />
              <FilterSelect label="Completion" name="completion" value={filters.completion} values={options.completion} onChange={updateFilter} />
              <FilterSelect label="Curated pack" name="packSlug" value={filters.packSlug} values={packOptions} onChange={updateFilter} />
            </div>

            {packCatalogue.status === "loading" ? (
              <p role="status" className="mt-3 text-sm text-muted">Loading published packs…</p>
            ) : null}
            {packCatalogue.status === "error" ? (
              <p role="status" className="mt-3 text-sm text-muted">Published packs are unavailable. You can still practice with Any pack.</p>
            ) : null}

            <div className="mt-7 rounded-xl border border-border bg-background/35 px-4 py-3">
              <p className="text-sm text-muted">
                {activeFilterCount === 0 ? "Full catalogue shuffle" : `${activeFilterCount} ${activeFilterCount === 1 ? "filter" : "filters"} active`}
              </p>
              <p className="mt-0.5 font-bold">Puzzles rotate without repeats until the available set is complete.</p>
            </div>

            {error && <p role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 text-sm text-danger-foreground">{error}</p>}

            <Button size="lg" className="mt-5 w-full" onClick={() => void start()} disabled={loading}>
              {loading ? <LoaderCircle aria-hidden="true" className="size-5 animate-spin" /> : <Headphones aria-hidden="true" className="size-5" />}
              {loading ? "Finding your mix…" : "Start practice"}
            </Button>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardContent>
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-xl border border-info/20 bg-info/10 text-info"><History aria-hidden="true" className="size-5" /></span>
                <div>
                  <p className="text-sm text-muted">Practice history</p>
                  <p className="font-display text-2xl font-semibold tabular-nums">{practiceGames.length} plays</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <Layers3 aria-hidden="true" className="size-6 text-score" />
              <h2 className="mt-4 font-display text-xl font-semibold">Same rules, zero stakes</h2>
              <p className="mt-2 leading-6 text-muted">Start with one cue, spend points on hints or layers, and learn how arrangements hide in plain sight.</p>
            </CardContent>
          </Card>
          <Card className="bg-primary/[0.055]">
            <CardContent className="flex gap-3">
              <Sparkles aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
              <p className="text-sm leading-6 text-muted"><strong className="text-foreground">Ear-training tip:</strong> lock onto the rhythm before chasing the melody. Timing often survives even the sparsest cue.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
