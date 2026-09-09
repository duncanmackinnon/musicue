"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, LoaderCircle, RotateCw } from "lucide-react";

import type { AttemptSnapshot } from "@/types/game";
import type { PublicPackDetail } from "@/types/packs";
import { tagAttemptWithPack, usePlayerStatistics } from "@/hooks/use-player-statistics";
import { Button } from "@/components/ui/button";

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
      <div className="mx-auto max-w-4xl py-6 sm:py-10">
        <Link href="/packs" className="inline-flex min-h-12 items-center gap-1.5 rounded-lg text-sm font-bold text-muted hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" />All packs
        </Link>
        <p role="status" className="mt-5 flex min-h-12 items-center gap-3 border-y border-border py-4 text-sm text-muted">
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-primary" />
          Loading pack…
        </p>
      </div>
    );
  }

  if (!pack || packError) {
    return (
      <section className="mx-auto max-w-xl py-16 sm:py-24" aria-labelledby="pack-unavailable-title">
        <h1 id="pack-unavailable-title" className="font-display text-3xl font-semibold">Pack unavailable</h1>
        <p role="alert" className="mt-3 leading-7 text-muted">{packError ?? "This pack could not be found."}</p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Button variant="outline" onClick={retry}>
            <RotateCw aria-hidden="true" className="size-4" />Retry
          </Button>
          <Button asChild><Link href="/packs">Browse packs</Link></Button>
        </div>
      </section>
    );
  }

  return (
    <div className="mx-auto max-w-4xl py-6 sm:py-10">
      <Link href="/packs" className="inline-flex min-h-12 items-center gap-1.5 rounded-lg text-sm font-bold text-muted hover:text-foreground">
        <ArrowLeft aria-hidden="true" className="size-4" />All packs
      </Link>
      <header className="mt-6 border-b border-border pb-8 sm:flex sm:items-end sm:justify-between sm:gap-8">
        <div className="max-w-2xl">
          <p className="text-sm font-bold text-muted">{pack.itemCount} puzzles · {pack.difficulty} · Sequential</p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">{pack.title}</h1>
          <p className="mt-3 leading-7 text-muted">{pack.description || "A progressive listening collection."}</p>
        </div>
        <div className="mt-6 shrink-0 sm:mt-0">
          <Button size="lg" className="w-full sm:min-w-40" onClick={() => void start()} disabled={starting}>
            {starting ? <LoaderCircle aria-hidden="true" className="size-5 animate-spin" /> : null}
            {solved ? "Continue pack" : "Start pack"}
          </Button>
        </div>
      </header>

      {startError ? <p role="alert" className="mt-5 border-l-2 border-danger px-4 py-2 text-sm text-danger-foreground">{startError}</p> : null}

      <section aria-labelledby="pack-route" className="pt-8">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="pack-route" className="font-display text-xl font-semibold">Progress</h2>
          <p className="text-sm text-muted tabular-nums">{solved} of {pack.itemCount}</p>
        </div>
        <ol className="mt-5 grid grid-cols-6 gap-2 sm:grid-cols-10" aria-label={`${solved} of ${pack.itemCount} pack puzzles completed`}>
          {pack.steps.map((step, index) => {
            const complete = index < solved;
            const current = index === solved;
            const status = complete ? "Solved" : current ? "Next" : "Queued";
            return (
              <li key={step.ordinal} aria-label={`Puzzle ${step.ordinal}: ${status}`}>
                <span
                  aria-hidden="true"
                  className={`grid size-10 place-items-center rounded-full border font-display text-sm font-bold ${complete ? "border-primary bg-primary text-primary-foreground" : current ? "border-score text-score" : "border-border text-muted"}`}
                >
                  {complete ? <Check aria-hidden="true" className="size-4" /> : step.ordinal}
                </span>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
