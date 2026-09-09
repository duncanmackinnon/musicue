"use client";

import { useEffect, useMemo, useState } from "react";

function nextUtcMidnight() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

function formatRemaining(milliseconds: number) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function Countdown({ target, compact = false }: { target?: string; compact?: boolean }) {
  const targetDate = useMemo(() => {
    if (target) {
      const date = new Date(target);
      if (!Number.isNaN(date.valueOf())) return date;
    }
    return nextUtcMidnight();
  }, [target]);
  const [remaining, setRemaining] = useState(() => targetDate.valueOf() - Date.now());

  useEffect(() => {
    const update = () => setRemaining(targetDate.valueOf() - Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [targetDate]);

  return (
    <time
      dateTime={targetDate.toISOString()}
      suppressHydrationWarning
      className={compact ? "tabular-nums font-bold text-foreground" : "tabular-nums font-display text-2xl font-semibold text-foreground"}
    >
      {formatRemaining(remaining)}
    </time>
  );
}
