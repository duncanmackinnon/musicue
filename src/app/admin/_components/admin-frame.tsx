"use client";

import {
  CalendarDays,
  Disc3,
  LayoutDashboard,
  Library,
  ListMusic,
  LogOut,
  Menu,
  PackageOpen,
  ShieldCheck,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const navigation = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard },
  { href: "/admin/catalog", label: "Catalogue", icon: Library },
  { href: "/admin/arrangements", label: "Arrangements", icon: Disc3 },
  { href: "/admin/packs", label: "Packs", icon: PackageOpen },
  { href: "/admin/schedule", label: "Schedule", icon: CalendarDays },
];

export function AdminFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [authState, setAuthState] = useState<"CHECKING" | "READY" | "DENIED">("CHECKING");
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/session", { cache: "no-store" }).then((response) => {
      if (!active) return;
      if (response.ok) {
        setAuthState("READY");
      } else {
        setAuthState("DENIED");
        const next = encodeURIComponent(pathname);
        router.replace(`/admin/login?next=${next}`);
      }
    }).catch(() => {
      if (!active) return;
      setAuthState("DENIED");
      router.replace(`/admin/login?next=${encodeURIComponent(pathname)}`);
    });
    return () => { active = false; };
  }, [pathname, router]);

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/admin/login");
    router.refresh();
  }

  if (authState !== "READY") {
    return (
      <main className="grid min-h-dvh place-items-center bg-[#080d0c] text-[#a9b3b0]">
        <div className="text-center">
          <ShieldCheck aria-hidden="true" className="mx-auto size-8 animate-pulse text-[#88f0c8] motion-reduce:animate-none" />
          <p className="mt-3 text-sm">{authState === "CHECKING" ? "Verifying admin session…" : "Returning to sign in…"}</p>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-dvh bg-[#080d0c] text-[#edf3f0]">
      <a href="#admin-main" className="sr-only z-[100] rounded-lg bg-[#59d9f7] px-4 py-2 font-bold text-black focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to content</a>
      <header className="sticky top-0 z-40 flex h-16 items-center border-b border-white/10 bg-[#0c1210]/95 px-4 backdrop-blur lg:hidden">
        <button type="button" aria-label="Open admin navigation" onClick={() => setMobileOpen(true)} className="grid size-12 place-items-center rounded-xl text-[#d7dfdc] hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><Menu aria-hidden="true" className="size-5" /></button>
        <Link href="/admin" className="ml-2 flex items-center gap-2 font-extrabold text-white"><Disc3 aria-hidden="true" className="size-5 text-[#88f0c8]" /> MusiCue Admin</Link>
      </header>

      {mobileOpen ? <button type="button" aria-label="Close admin navigation overlay" className="fixed inset-0 z-40 bg-black/65 lg:hidden" onClick={() => setMobileOpen(false)} /> : null}

      <aside className={`fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-white/10 bg-[#0c1210] p-4 transition-transform lg:translate-x-0 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex h-14 items-center justify-between px-2">
          <Link href="/admin" className="flex items-center gap-3 font-extrabold text-white" onClick={() => setMobileOpen(false)}>
            <span className="grid size-10 place-items-center rounded-xl bg-[#88f0c8]/12 text-[#88f0c8]"><Disc3 aria-hidden="true" className="size-5" /></span>
            MusiCue Admin
          </Link>
          <button type="button" aria-label="Close admin navigation" onClick={() => setMobileOpen(false)} className="grid size-10 place-items-center rounded-xl text-[#a9b3b0] hover:bg-white/5 lg:hidden"><X aria-hidden="true" className="size-5" /></button>
        </div>
        <nav aria-label="Admin" className="mt-7 space-y-1">
          {navigation.map((item) => {
            const active = item.href === "/admin" ? pathname === item.href : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link key={item.href} href={item.href} onClick={() => setMobileOpen(false)} aria-current={active ? "page" : undefined} className={`flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-[#59d9f7] ${active ? "bg-[#88f0c8]/12 text-[#a3f5d7]" : "text-[#9da8a4] hover:bg-white/5 hover:text-white"}`}>
                <Icon aria-hidden="true" className="size-5" /> {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto border-t border-white/10 pt-4">
          <Link href="/" className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm font-bold text-[#9da8a4] hover:bg-white/5 hover:text-white"><ListMusic aria-hidden="true" className="size-5" /> Open player</Link>
          <button type="button" onClick={logout} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-sm font-bold text-[#9da8a4] hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><LogOut aria-hidden="true" className="size-5" /> Sign out</button>
        </div>
      </aside>

      <div className="lg:pl-72">
        <main id="admin-main" tabIndex={-1} className="mx-auto min-h-dvh w-full max-w-[100rem] px-4 py-7 sm:px-7 lg:px-10 lg:py-10">{children}</main>
      </div>
    </div>
  );
}
