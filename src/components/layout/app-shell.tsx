"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { WifiOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { SettingsProvider } from "@/hooks/use-settings";
import { SignalLogo } from "@/components/brand/signal-logo";
import { SettingsSheet } from "@/components/settings/settings-sheet";

const navItems = [
  { href: "/play/today", label: "Today" },
  { href: "/practice", label: "Practice" },
  { href: "/packs", label: "Packs" },
  { href: "/party", label: "Party" },
  { href: "/statistics", label: "Stats" },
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
  const gameFocused = pathname === "/" || pathname.startsWith("/play/") || pathname.startsWith("/party");
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`)
    || (href === "/play/today" && pathname === "/")
    || (href === "/practice" && pathname.startsWith("/play/practice/"));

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

      <header className="border-b border-border bg-background pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <SignalLogo />
          <nav aria-label="Primary navigation" className="hidden h-full items-center gap-5 sm:flex">
            {navItems.map(({ href, label }) => {
              const active = isActive(href);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-12 items-center border-b-2 px-1 text-sm font-bold transition-colors duration-[140ms] motion-reduce:transition-none",
                    active ? "border-foreground text-foreground" : "border-transparent text-muted hover:text-foreground",
                  )}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
          <SettingsSheet />
        </div>
        <nav aria-label="Game navigation" className="border-t border-border sm:hidden">
          <div className="mx-auto grid max-w-xl grid-cols-5 px-3">
            {navItems.map(({ href, label }) => {
              const active = isActive(href);
              return (
                <Link key={href} href={href} aria-current={active ? "page" : undefined}
                  className={cn("flex min-h-11 items-center justify-center border-b-2 text-[0.8125rem] font-bold",
                    active ? "border-foreground text-foreground" : "border-transparent text-muted hover:text-foreground")}>
                  {label}
                </Link>
              );
            })}
          </div>
        </nav>
      </header>

      <main id="main-content" tabIndex={-1} className={cn("mx-auto w-full max-w-5xl px-4 sm:px-6", gameFocused ? "pb-[max(2rem,env(safe-area-inset-bottom))] sm:pb-12" : "pb-16")}>
        {children}
      </main>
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
