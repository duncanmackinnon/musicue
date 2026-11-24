"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, LoaderCircle } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import type { PublicPackCatalogue, PublicPackSummary } from "@/types/packs";
import { tagAttemptWithPack, usePlayerStatistics } from "@/hooks/use-player-statistics";
import { Button } from "@/components/ui/button";

type Filters = {
  genre: string;
  decade: string;
  difficulty: string;
  instrumentCount: string;
  completion: string;
  packSlug: string;
  minimumViews: string;
};

const options = {
  minimumViews: [
    ["", "Any view count"],
    ["100000000", "100 million+ views"],
  ],
  genre: [
    ["", "All genres"],
    ["Alternative", "Alternative"],
    ["Alternative Rap", "Alternative Rap"],
    ["Hard Rock", "Hard Rock"],
    ["Indie Rock", "Indie Rock"],
    ["Pop", "Pop"],
    ["Rock", "Rock"],
    ["Soundtrack", "Soundtrack"],
  ],
  decade: [
    ["", "Any decade"],
    ["1960", "1960s"],
    ["1970", "1970s"],
    ["1980", "1980s"],
    ["1990", "1990s"],
    ["2000", "2000s"],
    ["2010", "2010s"],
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
        className="h-12 w-full rounded-xl border border-border-strong bg-background/60 px-3.5 font-bold text-foreground focus:border-focus"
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
    minimumViews: "",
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

  const start = async (useFilters: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/practice/select", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(useFilters ? {
          ...(filters.genre ? { genre: filters.genre } : {}),
          ...(filters.decade ? { decade: Number(filters.decade) } : {}),
          ...(filters.difficulty ? { difficulty: filters.difficulty } : {}),
          ...(filters.instrumentCount ? { instrumentCount: Number(filters.instrumentCount) } : {}),
          ...(filters.completion !== "ALL" ? { completion: filters.completion } : {}),
          ...(filters.packSlug ? { packSlug: filters.packSlug } : {}),
          ...(filters.minimumViews ? { minimumViews: Number(filters.minimumViews) } : {}),
        } : {}),
      });
      const payload = (await response.json().catch(() => null)) as AttemptSnapshot | { error?: { message?: string } } | null;
      if (!response.ok || !payload || !("id" in payload)) {
        const message = payload && "error" in payload ? payload.error?.message : undefined;
        throw new Error(message ?? "No matching practice mix is available yet.");
      }
      if (useFilters && filters.packSlug) tagAttemptWithPack(payload.id, filters.packSlug);
      router.push(`/play/practice/${encodeURIComponent(payload.id)}`);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "Practice could not start. Please try again.");
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl py-8 sm:py-12">
      <header className="max-w-xl">
        <h1 className="font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">Practice</h1>
        <p className="mt-2 leading-7 text-muted">Play any song without affecting your daily streak.</p>
      </header>

      <section aria-labelledby="random-practice" className="mt-8 flex flex-col gap-5 border-y border-border py-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="random-practice" className="font-display text-xl font-semibold">Play a random song</h2>
          <p className="mt-1 text-sm text-muted">
            No repeats until the catalogue cycles · {practiceGames.length} {practiceGames.length === 1 ? "play" : "plays"}
          </p>
        </div>
        <Button size="lg" className="w-full sm:w-auto sm:min-w-40" onClick={() => void start(false)} disabled={loading}>
          {loading ? <LoaderCircle aria-hidden="true" className="size-5 animate-spin" /> : null}
          {loading ? "Finding a song…" : "Start random"}
        </Button>
      </section>

      {error ? <p role="alert" className="mt-5 border-l-2 border-danger px-4 py-2 text-sm text-danger-foreground">{error}</p> : null}

      <details className="group border-b border-border">
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-3 font-bold focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3 [&::-webkit-details-marker]:hidden">
          <span>Filters</span>
          <span className="inline-flex items-center gap-2 text-sm font-normal text-muted">
            {activeFilterCount === 0 ? "Optional" : `${activeFilterCount} active`}
            <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
          </span>
        </summary>
        <div className="border-t border-border py-6">
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            <FilterSelect label="Minimum YouTube views" name="minimumViews" value={filters.minimumViews} values={options.minimumViews} onChange={updateFilter} />
            <FilterSelect label="Genre" name="genre" value={filters.genre} values={options.genre} onChange={updateFilter} />
            <FilterSelect label="Decade" name="decade" value={filters.decade} values={options.decade} onChange={updateFilter} />
            <FilterSelect label="Difficulty" name="difficulty" value={filters.difficulty} values={options.difficulty} onChange={updateFilter} />
            <FilterSelect label="Instrument count" name="instrumentCount" value={filters.instrumentCount} values={options.instrumentCount} onChange={updateFilter} />
            <FilterSelect label="Completion" name="completion" value={filters.completion} values={options.completion} onChange={updateFilter} />
            <FilterSelect label="Curated pack" name="packSlug" value={filters.packSlug} values={packOptions} onChange={updateFilter} />
          </div>

          {packCatalogue.status === "loading" ? <p role="status" className="mt-4 text-sm text-muted">Loading packs…</p> : null}
          {packCatalogue.status === "error" ? (
            <p role="status" className="mt-4 text-sm text-muted">Published packs are unavailable. You can still practice with Any pack.</p>
          ) : null}

          <Button className="mt-6 w-full sm:w-auto sm:min-w-40" onClick={() => void start(true)} disabled={loading}>
            {loading ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
            {loading ? "Finding a song…" : "Start practice"}
          </Button>
        </div>
      </details>
    </div>
  );
}
