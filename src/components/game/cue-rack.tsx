import { cn } from "@/lib/utils";
import type { InstrumentSlot } from "@/types/game";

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
      className="grid grid-cols-2 gap-x-4 gap-y-3 min-[400px]:grid-cols-3 sm:flex sm:gap-5"
    >
      {slots.map((slot, index) => {
        const live = terminal || index < revealedCount;
        const isNew = live && newestSlot === index + 1;
        const state = isNew ? "New layer" : live ? "Live" : index === revealedCount ? "Next cue" : "Locked";
        return (
          <li
            key={`${slot.slot}-${slot.label}`}
            className={cn(
              "min-w-0 flex-1 border-t-2 pt-3",
              live ? "border-primary" : "border-border-strong text-muted",
            )}
          >
            <span className="flex items-baseline gap-2">
              <span className="text-[0.8125rem] text-muted tabular-nums">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span className={cn("text-sm font-bold", live ? "text-foreground" : "text-muted")}>
                {slot.label}
              </span>
            </span>
            <span className={cn("mt-1 block text-[0.8125rem]", live ? "text-foreground" : "text-muted")}>
              {state}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
