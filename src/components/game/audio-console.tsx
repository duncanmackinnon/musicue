"use client";

import { LoaderCircle, Pause, Play, RotateCcw } from "lucide-react";

import type { AudioTransportState } from "@/lib/audio";
import { Button } from "@/components/ui/button";

function formatTime(seconds: number) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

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
    <section aria-labelledby="transport-title">
      <h2 id="transport-title" className="sr-only">Audio player</h2>

      <div className="flex items-center gap-4 sm:gap-5">
        <button
          type="button"
          onClick={onToggle}
          disabled={initialLoading || unavailable || state.loadedSlots.length === 0}
          aria-label={label}
          className="ui-pressable grid size-16 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-[background-color,opacity] duration-150 hover:bg-primary-hover focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-4 disabled:bg-raised disabled:text-muted disabled:opacity-70 sm:size-18"
        >
          {initialLoading ? (
            <LoaderCircle aria-hidden="true" className="size-7 animate-spin" />
          ) : playing ? (
            <Pause aria-hidden="true" className="size-7 fill-current" />
          ) : (
            <Play aria-hidden="true" className="ml-1 size-7 fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex min-h-11 items-center justify-between gap-2">
            <p className="text-base font-bold">
              {initialLoading ? `Loading cue ${state.loadingSlot ?? ""}…`
                : loadingLayer ? `Loading cue ${state.loadingSlot}…` : label}
            </p>
            <Button variant="ghost" size="icon" onClick={onReplay}
              disabled={!state.loadedSlots.length} aria-label="Replay mix from the beginning"
              className="-mr-2 size-11 min-h-11">
              <RotateCcw aria-hidden="true" className="size-4" />
            </Button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-sm bg-border-strong" aria-hidden="true">
            <span className="block h-full w-full origin-left bg-primary transition-transform duration-[120ms] motion-reduce:transition-none"
              style={{ transform: `scaleX(${progress})` }} />
          </div>
          <div className="mt-2 flex justify-between text-[0.8125rem] text-muted tabular-nums">
            <span>{formatTime(state.positionSeconds)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>
      </div>

      {state.error && (
        <div role="alert" className="mt-4 text-sm text-danger-foreground">
          <p>{state.error}</p>
          <Button variant="ghost" size="sm" onClick={onRetry} className="mt-1 -ml-3">
            Retry audio
          </Button>
        </div>
      )}
    </section>
  );
}
