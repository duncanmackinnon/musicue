import { AudioLines, CircleDot, Drum, Guitar, KeyboardMusic, LockKeyhole, Music2, Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";
import type { InstrumentSlot } from "@/types/game";

function InstrumentGlyph({ instrument }: { instrument: string }) {
  const key = instrument.toLocaleLowerCase();
  const Icon = key.includes("drum") || key.includes("percussion")
    ? Drum
    : key.includes("guitar") || key.includes("bass")
      ? Guitar
      : key.includes("piano") || key.includes("key")
        ? KeyboardMusic
        : key.includes("synth") || key.includes("string")
          ? AudioLines
          : Music2;
  return <Icon aria-hidden="true" className="size-5" strokeWidth={1.8} />;
}

export function CueRack({
  slots,
  revealedCount,
  newestSlot,
  terminal = false,
}: {
  slots: InstrumentSlot[];
  revealedCount: number;
  newestSlot?: number;
  terminal?: boolean;
}) {
  const availableCount = terminal ? slots.length : revealedCount;
  return (
    <ol
      aria-label={terminal ? `All ${slots.length} layers available` : `${availableCount} of ${slots.length} instrument layers revealed`}
      className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"
    >
      {slots.map((slot, index) => {
        const live = terminal || index < revealedCount;
        const isNew = live && newestSlot === index + 1;
        const state = isNew ? "New layer" : live ? "Live" : index === revealedCount ? "Locked" : "Unavailable";
        return (
          <li
            key={`${slot.slot}-${slot.label}`}
            className={cn(
              "relative flex min-h-16 items-center gap-3 overflow-hidden rounded-xl border px-3.5 py-2.5 transition-[border-color,background-color,opacity]",
              live ? "border-primary/30 bg-primary/[0.07]" : "border-border bg-background/35 text-muted",
              isNew && "animate-cue-in border-primary/65 shadow-[var(--shadow-cue)]",
            )}
          >
            <span
              className={cn(
                "grid size-10 shrink-0 place-items-center rounded-lg border",
                live ? "border-primary/25 bg-primary/10 text-primary" : "border-border bg-white/[0.025] text-muted",
              )}
            >
              {live ? <InstrumentGlyph instrument={slot.instrument} /> : <LockKeyhole aria-hidden="true" className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.68rem] font-bold tracking-[0.16em] text-muted uppercase">
                Cue {String(index + 1).padStart(2, "0")}
              </span>
              <span className={cn("block font-bold leading-5", live ? "text-foreground" : "text-muted")}>{slot.label}</span>
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 text-xs font-bold",
                isNew ? "text-score" : live ? "text-primary" : "text-muted",
              )}
            >
              {isNew ? <Sparkles aria-hidden="true" className="size-3.5" /> : live ? <CircleDot aria-hidden="true" className="size-3.5" /> : null}
              {state}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
