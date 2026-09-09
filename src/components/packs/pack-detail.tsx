"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Check, Headphones, Layers3, LoaderCircle, Radio, RotateCw, Route } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import type { PublicPackDetail } from "@/types/packs";
import { tagAttemptWithPack, usePlayerStatistics } from "@/hooks/use-player-statistics";
import { PackArt, patternForPack } from "@/components/packs/pack-art";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type ApiErrorPayload = { error?: { message?: string } };

export function PackDetail({ slug }: { slug: string }) {
  const router = useRouter();
  const { games } = usePlayerStatistics();
  const [pack, setPack] = useState<PublicPackDetail>();
  const [packLoading, setPackLoading] = useState(true);
  const [packError, setPackError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/packs/${encodeURIComponent(slug)}`, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => null)) as PublicPackDetail | ApiErrorPayload | null;
        if (!response.ok || !payload || !("slug" in payload)) {
          const message = payload && "error" in payload ? payload.error?.message : undefined;
          throw new Error(message ?? "This published pack could not be found.");
        }
        setPack(payload);
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setPackError(reason instanceof Error ? reason.message : "This published pack could not be found.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setPackLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey, slug]);

  const retry = () => {
    setPack(undefined);
    setPackLoading(true);
    setPackError(undefined);
    setReloadKey((value) => value + 1);
  };

  const solved = useMemo(() => {
    if (!pack) return 0;
    return Math.min(
      pack.itemCount,
      games.filter((game) => game.mode === "PRACTICE" && game.solved && game.packSlug === pack.slug).length,
    );
  }, [games, pack]);

  const start = async () => {
    if (!pack) return;
    setStarting(true);
    setStartError(undefined);
    try {
      const response = await fetch("/api/practice/select", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packSlug: pack.slug }),
      });
      const payload = (await response.json().catch(() => null)) as AttemptSnapshot | ApiErrorPayload | null;
      if (!response.ok || !payload || !("id" in payload)) {
        const message = payload && "error" in payload ? payload.error?.message : undefined;
        throw new Error(message ?? "This pack is not ready to play yet.");
      }
      tagAttemptWithPack(payload.id, pack.slug);
      router.push(`/play/practice/${encodeURIComponent(payload.id)}`);
    } catch (reason) {
      setStartError(reason instanceof Error ? reason.message : "Could not open this pack.");
      setStarting(false);
    }
  };

  if (packLoading) {
    return (
      <div className="py-6 sm:py-10">
        <Link href="/packs" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-bold text-muted hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" />All packs
        </Link>
        <div role="status" className="mt-3 flex min-h-[28rem] items-center justify-center gap-3 rounded-[var(--radius-hero)] border border-border bg-surface text-muted">
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-primary" />
          Loading pack…
        </div>
      </div>
    );
  }

  if (!pack || packError) {
    return (
      <div className="mx-auto flex min-h-[70dvh] max-w-xl items-center py-10">
        <Card className="w-full text-center">
          <CardContent className="py-11">
            <AlertTriangle aria-hidden="true" className="mx-auto size-9 text-score" />
            <h1 className="mt-4 font-display text-2xl font-semibold">Pack unavailable</h1>
            <p role="alert" className="mx-auto mt-2 max-w-sm leading-6 text-muted">{packError ?? "This published pack could not be found."}</p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <Button variant="outline" onClick={retry}>
                <RotateCw aria-hidden="true" className="size-4" />Retry
              </Button>
              <Button asChild><Link href="/packs">Browse published packs</Link></Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="py-6 sm:py-10">
      <Link href="/packs" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-bold text-muted hover:text-foreground">
        <ArrowLeft aria-hidden="true" className="size-4" />All packs
      </Link>
      <div className="mt-3 grid overflow-hidden rounded-[var(--radius-hero)] border border-border-strong bg-surface shadow-[var(--shadow-stage)] lg:grid-cols-[0.88fr_1.12fr]">
        <PackArt pattern={patternForPack(pack.slug)} className="h-72 lg:h-full lg:min-h-[28rem]" />
        <div className="p-6 sm:p-9 lg:p-12">
          <Badge variant="score"><Layers3 aria-hidden="true" className="size-3.5" />{pack.itemCount} puzzle sequence</Badge>
          <h1 className="mt-4 font-display text-4xl font-semibold tracking-[-0.05em] sm:text-5xl">{pack.title}</h1>
          <p className="mt-4 max-w-xl text-lg leading-8 text-muted">{pack.description || "A curated progressive listening run."}</p>
          <div className="mt-7 flex flex-wrap gap-3 text-sm font-bold text-muted">
            <span className="rounded-full border border-border bg-background/35 px-3 py-1.5">{pack.difficulty}</span>
            <span className="rounded-full border border-border bg-background/35 px-3 py-1.5">Sequential play</span>
            <span className="rounded-full border border-border bg-background/35 px-3 py-1.5">No streak impact</span>
          </div>
          {startError && <p role="alert" className="mt-5 rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 text-sm text-danger-foreground">{startError}</p>}
          <Button size="lg" className="mt-7 w-full sm:w-auto sm:min-w-52" onClick={() => void start()} disabled={starting}>
            {starting ? <LoaderCircle aria-hidden="true" className="size-5 animate-spin" /> : <Headphones aria-hidden="true" className="size-5" />}
            {solved ? "Continue pack" : "Start pack"}
          </Button>
        </div>
      </div>

      <section aria-labelledby="pack-route" className="mt-8 grid gap-5 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardContent>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold tracking-[0.14em] text-primary uppercase">Listening route</p>
                <h2 id="pack-route" className="mt-1 font-display text-xl font-semibold">Your progression</h2>
              </div>
              <Route aria-hidden="true" className="size-5 text-muted" />
            </div>
            <ol className="mt-5 grid grid-cols-5 gap-2 sm:grid-cols-8 lg:grid-cols-10" aria-label={`${solved} of ${pack.itemCount} pack puzzles completed`}>
              {pack.steps.map((step, index) => {
                const complete = index < solved;
                const current = index === solved;
                return (
                  <li key={step.ordinal} className="text-center">
                    <span className={`mx-auto grid size-10 place-items-center rounded-full border font-display text-sm font-bold ${complete ? "border-primary bg-primary text-primary-foreground" : current ? "border-score bg-score/10 text-score" : "border-border bg-background/40 text-muted"}`}>
                      {complete ? <Check aria-hidden="true" className="size-4" /> : step.ordinal}
                    </span>
                    <span className="mt-2 block text-[0.68rem] font-bold text-muted">{complete ? "Solved" : current ? "Next" : "Queued"}</span>
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>
        <Card className="bg-primary/[0.055]">
          <CardContent>
            <Radio aria-hidden="true" className="size-6 text-primary" />
            <h2 className="mt-3 font-display text-lg font-semibold">Pack flow</h2>
            <p className="mt-1 text-sm leading-6 text-muted">The server selects the first unplayed item in this published order. Refreshing restores its protected attempt.</p>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
