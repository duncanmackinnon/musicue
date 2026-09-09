import { AudioLines, Drum, Guitar, KeyboardMusic, LockKeyhole, Music2 } from "lucide-react";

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
  return <Icon aria-hidden="true" className="size-4" strokeWidth={1.8} />;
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
      className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2 sm:grid-cols-3"
    >
      {slots.map((slot, index) => {
        const live = terminal || index < revealedCount;
        const isNew = live && newestSlot === index + 1;
        const state = isNew ? "New layer" : live ? "Live" : index === revealedCount ? "Locked" : "Unavailable";
        return (
          <li
            key={`${slot.slot}-${slot.label}`}
            className={cn(
              "flex min-h-14 min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2",
              live ? "border-primary/25 bg-primary/[0.055]" : "border-border bg-transparent text-muted",
              isNew && "border-primary/60",
            )}
          >
            <span className={cn("shrink-0", live ? "text-primary" : "text-muted")}>
              {live ? <InstrumentGlyph instrument={slot.instrument} /> : <LockKeyhole aria-hidden="true" className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[0.65rem] font-bold tracking-[0.12em] text-muted uppercase">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span className={cn("block truncate text-sm font-bold", live ? "text-foreground" : "text-muted")} title={slot.label}>
                {slot.label}
              </span>
            </span>
            <span className={cn("text-[0.65rem] font-bold", isNew ? "text-score" : live ? "text-primary" : "text-muted")}>
              {state}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
