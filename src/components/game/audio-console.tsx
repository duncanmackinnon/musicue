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
    <section aria-labelledby="transport-title" className="py-2 text-center">
      <h2 id="transport-title" className="sr-only">Audio player</h2>

      <div className="flex items-center justify-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          onClick={onReplay}
          disabled={!state.loadedSlots.length}
          aria-label="Replay mix from the beginning"
          className="rounded-full"
        >
          <RotateCcw aria-hidden="true" className="size-5" />
        </Button>

        <button
          type="button"
          onClick={onToggle}
          disabled={initialLoading || unavailable || state.loadedSlots.length === 0}
          aria-label={label}
          className="ui-pressable grid size-20 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-4 enabled:active:scale-[0.97] disabled:bg-raised disabled:text-muted disabled:opacity-70 motion-reduce:active:scale-100 sm:size-24"
        >
          {initialLoading ? (
            <LoaderCircle aria-hidden="true" className="size-7 animate-spin" />
          ) : playing ? (
            <Pause aria-hidden="true" className="size-7 fill-current" />
          ) : (
            <Play aria-hidden="true" className="ml-1 size-7 fill-current" />
          )}
        </button>

        <span className="size-12" aria-hidden="true" />
      </div>

      <p className="mt-2 text-sm font-bold">
        {initialLoading
          ? `Loading cue ${state.loadingSlot ?? ""}…`
          : loadingLayer
            ? `Loading cue ${state.loadingSlot}…`
            : label}
      </p>

      <div className="mx-auto mt-3 flex max-w-sm items-center gap-3">
        <span className="w-9 text-right text-xs text-muted tabular-nums">{formatTime(state.positionSeconds)}</span>
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
          <span
            className="block h-full w-full origin-left rounded-full bg-primary transition-transform duration-[120ms] motion-reduce:transition-none"
            style={{ transform: `scaleX(${progress})` }}
          />
        </div>
        <span className="w-9 text-left text-xs text-muted tabular-nums">{formatTime(duration)}</span>
      </div>

      {state.error && (
        <div role="alert" className="mx-auto mt-4 max-w-sm border-l-2 border-danger pl-3 text-left text-sm text-danger-foreground">
          <p>{state.error}</p>
          <Button variant="ghost" size="sm" onClick={onRetry} className="mt-1 -ml-3">
            Retry audio
          </Button>
        </div>
      )}
    </section>
  );
}
