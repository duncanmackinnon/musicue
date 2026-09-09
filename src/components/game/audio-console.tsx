"use client";

import { LoaderCircle, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";

import { cn } from "@/lib/utils";
import type { AudioTransportState } from "@/lib/audio";
import { Button } from "@/components/ui/button";

function formatTime(seconds: number) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

const barHeights = [28, 52, 74, 42, 90, 62, 34, 82, 48, 68, 38, 58];

export function AudioConsole({
  state,
  fallbackDuration,
  onToggle,
  onReplay,
  onRetry,
}: {
  state: AudioTransportState;
  fallbackDuration: number;
  onToggle: () => void;
  onReplay: () => void;
  onRetry: () => void;
}) {
  const duration = state.durationSeconds || fallbackDuration;
  const progress = duration > 0 ? Math.min(1, state.positionSeconds / duration) : 0;
  const playing = state.status === "PLAYING";
  const initialLoading = state.loadedSlots.length === 0 && (state.status === "LOADING" || state.loadingSlot !== null);
  const loadingLayer = state.loadedSlots.length > 0 && state.loadingSlot !== null;
  const unavailable = state.loadedSlots.length === 0 && state.status === "ERROR";
  const label = playing
    ? "Pause mix"
    : state.needsUserGesture
      ? "Tap to replay"
      : state.positionSeconds > 0
        ? "Resume mix"
        : "Play mix";

  return (
    <section aria-labelledby="transport-title" className="relative overflow-hidden rounded-[var(--radius-hero)] border border-border bg-soft px-5 py-7 text-center shadow-[var(--shadow-stage)] sm:px-7">
      <div className="stage-grid absolute inset-0 opacity-60" aria-hidden="true" />
      <div className="relative">
        <div className="flex items-center justify-between text-xs font-bold tracking-[0.15em] text-muted uppercase">
          <h2 id="transport-title">Main transport</h2>
          <span className="inline-flex items-center gap-1.5">
            {state.volume === 0 ? <VolumeX aria-hidden="true" className="size-3.5" /> : <Volume2 aria-hidden="true" className="size-3.5" />}
            Mix {state.loadedSlots.length ? "ready" : "loading"}
          </span>
        </div>

        <div className="mt-7 flex items-center justify-center gap-5 sm:gap-8">
          <Button variant="ghost" size="icon" onClick={onReplay} disabled={!state.loadedSlots.length} aria-label="Replay mix from the beginning">
            <RotateCcw aria-hidden="true" className="size-5" />
          </Button>

          <div
            className="grid size-28 place-items-center rounded-full p-[4px] shadow-[0_0_55px_rgb(79_225_176_/_18%)]"
            style={{ background: `conic-gradient(var(--primary) ${progress * 360}deg, var(--border) 0deg)` }}
          >
            <button
              type="button"
              onClick={onToggle}
              disabled={initialLoading || unavailable || state.loadedSlots.length === 0}
              aria-label={label}
              className="grid size-full place-items-center rounded-full border-[7px] border-background bg-primary text-primary-foreground transition-transform hover:scale-[1.025] disabled:bg-raised disabled:text-muted disabled:opacity-75"
            >
              {initialLoading ? (
                <LoaderCircle aria-hidden="true" className="size-8 animate-spin" />
              ) : playing ? (
                <Pause aria-hidden="true" className="size-8 fill-current" />
              ) : (
                <Play aria-hidden="true" className="ml-1 size-8 fill-current" />
              )}
            </button>
          </div>

          <div aria-hidden="true" className="flex h-12 w-12 items-center justify-center gap-[2px] text-primary">
            {barHeights.slice(0, 6).map((height, index) => (
              <span
                key={index}
                className={cn("w-[3px] origin-center rounded-full bg-current", playing && "animate-[equalize_900ms_ease-in-out_infinite]")}
                style={{ height: `${height}%`, animationDelay: `${index * -110}ms` }}
              />
            ))}
          </div>
        </div>

        <p className="mt-4 font-bold text-foreground">
          {initialLoading
            ? `Loading cue ${state.loadingSlot ?? ""}…`
            : loadingLayer
              ? `Loading cue ${state.loadingSlot} · prior mix ready`
              : label}
        </p>
        <div className="mx-auto mt-3 flex max-w-md items-center gap-3">
          <span className="w-10 text-right text-xs text-muted tabular-nums">{formatTime(state.positionSeconds)}</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
            <span className="block h-full rounded-full bg-primary transition-[width] duration-[120ms]" style={{ width: `${progress * 100}%` }} />
          </div>
          <span className="w-10 text-left text-xs text-muted tabular-nums">{formatTime(duration)}</span>
        </div>

        {state.error && (
          <div role="alert" className="mt-5 rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 text-left text-sm text-danger-foreground">
            <p>{state.error}</p>
            <Button variant="ghost" size="sm" onClick={onRetry} className="mt-1 -ml-3 text-foreground">
              Retry audio
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
