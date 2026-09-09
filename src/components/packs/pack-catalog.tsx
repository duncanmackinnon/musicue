"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, LoaderCircle, RotateCw } from "lucide-react";

import { Button } from "@/components/ui/button";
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
    <div className="mx-auto max-w-4xl py-8 sm:py-12">
      <header className="max-w-xl">
        <h1 className="font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">Packs</h1>
        <p className="mt-2 leading-7 text-muted">Play song collections in order.</p>
      </header>

      {loading ? (
        <p role="status" className="mt-8 flex min-h-12 items-center gap-3 border-y border-border py-4 text-sm text-muted">
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-primary" />
          Loading packs…
        </p>
      ) : null}

      {!loading && error ? (
        <section className="mt-8 border-y border-border py-6" aria-labelledby="packs-error-title">
          <h2 id="packs-error-title" className="font-display text-xl font-semibold">Packs are unavailable</h2>
          <p role="alert" className="mt-2 text-muted">{error}</p>
          <Button variant="outline" className="mt-5" onClick={retry}>
            <RotateCw aria-hidden="true" className="size-4" />Retry
          </Button>
        </section>
      ) : null}

      {!loading && !error && packs.length === 0 ? (
        <section className="mt-8 border-y border-border py-7">
          <h2 className="font-display text-xl font-semibold">No packs yet</h2>
          <p className="mt-2 text-muted">New collections will appear here.</p>
        </section>
      ) : null}

      {!loading && !error && packs.length > 0 ? (
        <section aria-label="Available puzzle packs" className="mt-8 border-y border-border">
          <ul className="divide-y divide-border">
            {packs.map((pack) => (
              <li key={pack.slug}>
                <Link
                  href={`/packs/${encodeURIComponent(pack.slug)}`}
                  className="group flex min-h-24 items-center justify-between gap-5 px-1 py-5 transition-colors duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-raised focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3 motion-reduce:transition-none sm:px-4"
                >
                  <div className="min-w-0">
                    <h2 className="font-display text-xl font-semibold text-foreground">{pack.title}</h2>
                    <span className="mt-1 block text-sm leading-6 text-muted">{pack.description || "A progressive listening collection."}</span>
                    <span className="mt-2 block text-xs font-bold text-muted">
                      <span>{`${pack.itemCount} ${pack.itemCount === 1 ? "puzzle" : "puzzles"}`}</span>
                      <span> · {pack.difficulty}</span>
                    </span>
                  </div>
                  <ArrowRight aria-hidden="true" className="size-5 shrink-0 text-muted group-hover:text-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
