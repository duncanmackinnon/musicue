"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Layers3, LibraryBig, LoaderCircle, RotateCw } from "lucide-react";

import { PackArt, patternForPack } from "@/components/packs/pack-art";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { PublicPackCatalogue, PublicPackSummary } from "@/types/packs";

type PackApiError = { error?: { message?: string } };

export function PackCatalog() {
  const [packs, setPacks] = useState<PublicPackSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/packs", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => null)) as PublicPackCatalogue | PackApiError | null;
        if (!response.ok || !payload || !("packs" in payload) || !Array.isArray(payload.packs)) {
          const message = payload && "error" in payload ? payload.error?.message : undefined;
          throw new Error(message ?? "Published packs could not be loaded.");
        }
        setPacks(payload.packs);
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setError(reason instanceof Error ? reason.message : "Published packs could not be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey]);

  const retry = () => {
    setPacks([]);
    setLoading(true);
    setError(undefined);
    setReloadKey((value) => value + 1);
  };

  return (
    <div className="py-8 sm:py-12">
      <header className="max-w-2xl">
        <Badge variant="score"><LibraryBig aria-hidden="true" className="size-3.5" />Curated runs</Badge>
        <h1 className="text-balance mt-4 font-display text-4xl font-semibold tracking-[-0.05em] sm:text-5xl">Follow a theme through the mix.</h1>
        <p className="mt-3 text-lg leading-8 text-muted">Packs keep their puzzle order, so each completed cue moves you cleanly to the next stage.</p>
      </header>

      {loading ? (
        <div role="status" className="mt-8 flex min-h-48 items-center justify-center gap-3 rounded-[var(--radius-card)] border border-border bg-surface text-muted">
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-primary" />
          Loading published packs…
        </div>
      ) : null}

      {!loading && error ? (
        <Card className="mt-8 border-danger/30 text-center">
          <CardContent className="py-10">
            <AlertTriangle aria-hidden="true" className="mx-auto size-8 text-danger" />
            <h2 className="mt-4 font-display text-xl font-semibold">The pack shelf is unavailable</h2>
            <p role="alert" className="mx-auto mt-2 max-w-md text-muted">{error}</p>
            <Button variant="outline" className="mt-5" onClick={retry}>
              <RotateCw aria-hidden="true" className="size-4" />Retry
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {!loading && !error && packs.length === 0 ? (
        <Card className="mt-8 text-center">
          <CardContent className="py-12">
            <LibraryBig aria-hidden="true" className="mx-auto size-8 text-muted" />
            <h2 className="mt-4 font-display text-xl font-semibold">No published packs yet</h2>
            <p className="mt-2 text-muted">The next curated listening run is still being tuned.</p>
          </CardContent>
        </Card>
      ) : null}

      {!loading && !error && packs.length > 0 ? (
        <section aria-label="Available puzzle packs" className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {packs.map((pack) => (
            <Link key={pack.slug} href={`/packs/${encodeURIComponent(pack.slug)}`} className="group rounded-[var(--radius-card)] focus:outline-none">
              <Card className="h-full overflow-hidden transition-[border-color,transform] duration-[180ms] group-hover:-translate-y-1 group-hover:border-border-strong group-focus-visible:outline-3 group-focus-visible:outline-focus group-focus-visible:outline-offset-3">
                <PackArt pattern={patternForPack(pack.slug)} />
                <CardContent>
                  <Badge variant="muted"><Layers3 aria-hidden="true" className="size-3" />{pack.itemCount} {pack.itemCount === 1 ? "puzzle" : "puzzles"}</Badge>
                  <h2 className="mt-4 font-display text-2xl font-semibold tracking-tight">{pack.title}</h2>
                  <p className="mt-2 leading-6 text-muted">{pack.description || "A curated progressive listening run."}</p>
                  <div className="mt-5 flex items-center justify-between border-t border-border pt-4 text-sm">
                    <span className="font-bold text-muted">{pack.difficulty}</span>
                    <span className="inline-flex items-center gap-1 font-bold text-primary">Open pack <ArrowRight aria-hidden="true" className="size-4 transition-transform group-hover:translate-x-1" /></span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </section>
      ) : null}
    </div>
  );
}
