import Link from "next/link";

import { cn } from "@/lib/utils";

type SignalLogoProps = {
  compact?: boolean;
  className?: string;
};

export function SignalMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-8 shrink-0", className)}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M20 4a16 16 0 0 1 11.31 4.69" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
      <path d="M33.86 12a16 16 0 0 1 0 16" stroke="currentColor" strokeOpacity=".28" strokeWidth="5" strokeLinecap="round" />
      <path d="M31.31 31.31a16 16 0 0 1-11.31 4.69" stroke="currentColor" strokeOpacity=".28" strokeWidth="5" strokeLinecap="round" />
      <path d="M16 35.49A16 16 0 0 1 5.36 25.66" stroke="currentColor" strokeOpacity=".28" strokeWidth="5" strokeLinecap="round" />
      <path d="M4.51 16A16 16 0 0 1 12 6.14" stroke="currentColor" strokeOpacity=".28" strokeWidth="5" strokeLinecap="round" />
      <circle cx="20" cy="20" r="3.5" fill="currentColor" />
    </svg>
  );
}

export function SignalLogo({ compact = false, className }: SignalLogoProps) {
  return (
    <Link
      href="/"
      aria-label="MusiCue home"
      className={cn(
        "inline-flex min-h-12 items-center gap-2 rounded-xl text-primary transition-opacity hover:opacity-85",
        className,
      )}
    >
      <SignalMark />
      {!compact && <span className="font-display text-[1.15rem] font-bold tracking-[-0.04em] text-foreground">MusiCue</span>}
    </Link>
  );
}
