"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChartNoAxesColumnIncreasing,
  Disc3,
  LibraryBig,
  Radio,
  UsersRound,
  WifiOff,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { SettingsProvider } from "@/hooks/use-settings";
import { SignalLogo } from "@/components/brand/signal-logo";
import { SettingsSheet } from "@/components/settings/settings-sheet";

const navItems = [
  { href: "/play/today", label: "Today", icon: Radio },
  { href: "/practice", label: "Practice", icon: Disc3 },
  { href: "/packs", label: "Packs", icon: LibraryBig },
  { href: "/party", label: "Party", icon: UsersRound },
  { href: "/statistics", label: "Stats", icon: ChartNoAxesColumnIncreasing },
] as const;

function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    void navigator.serviceWorker.register("/sw.js");
  }, []);
  return null;
}

function OnlineBanner() {
  const online = useOnlineStatus();
  if (online) return null;
  return (
    <div role="status" className="border-b border-border bg-surface px-4 py-2 text-center text-sm font-bold text-score">
      <WifiOff aria-hidden="true" className="mr-2 inline size-4" />
      You’re offline. Reconnect to play or load audio.
    </div>
  );
}

function AppShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const gameFocused = pathname.startsWith("/play/") || pathname.startsWith("/party");

  if (pathname.startsWith("/admin")) return <>{children}</>;

  return (
    <div className="min-h-dvh">
      <a
        href="#main-content"
        className="fixed top-2 left-2 z-[100] -translate-y-20 rounded-md bg-focus px-4 py-3 font-bold text-stage-950 focus:translate-y-0"
      >
        Skip to content
      </a>
      <ServiceWorkerRegistration />
      <OnlineBanner />

      <header className="sticky top-0 z-40 border-b border-border bg-background">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <SignalLogo />
          {!gameFocused ? (
            <nav aria-label="Primary navigation" className="hidden items-center gap-1 lg:flex">
              {navItems.map(({ href, label }) => {
                const active = pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-12 items-center rounded-md px-3 text-sm font-bold transition-colors duration-[140ms] motion-reduce:transition-none",
                      active ? "text-primary" : "text-muted hover:text-foreground",
                    )}
                  >
                    {label}
                  </Link>
                );
              })}
            </nav>
          ) : null}
          <SettingsSheet />
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className={cn("mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8", gameFocused ? "pb-8 sm:pb-12" : "pb-28")}>
        {children}
      </main>

      {!gameFocused && (
        <nav
          aria-label="Game navigation"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background pb-[max(env(safe-area-inset-bottom),0.35rem)] lg:hidden"
        >
          <div className="mx-auto grid max-w-xl grid-cols-5 px-1 pt-1.5">
            {navItems.map(({ href, icon: Icon, label }) => {
              const active = pathname === href || pathname.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center gap-1 rounded-md px-1 text-[0.7rem] font-bold transition-colors duration-[140ms] motion-reduce:transition-none",
                    active ? "text-primary" : "text-muted hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden="true" className="size-5" strokeWidth={active ? 2.4 : 1.8} />
                  {label}
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SettingsProvider>
      <AppShellInner>{children}</AppShellInner>
    </SettingsProvider>
  );
}
