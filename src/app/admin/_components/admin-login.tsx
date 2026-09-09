"use client";

import { KeyRound, ShieldCheck } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";
import { adminApiError } from "./admin-ui";

export function AdminLogin() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const passwordInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    // A user (or browser password manager) can populate the server-rendered
    // field before React attaches its input handler. Preserve that value when
    // hydration finishes instead of leaving the submit control disabled.
    setPassword(passwordInput.current?.value ?? "");
    setHydrated(true);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submittedPassword = passwordInput.current?.value ?? password;
    if (!submittedPassword) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: submittedPassword }),
      });
      const payload = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(adminApiError(payload, "The password was not accepted."));
      const requested = searchParams.get("next");
      const destination = requested?.startsWith("/admin") && !requested.startsWith("//")
        ? requested
        : "/admin";
      router.replace(destination);
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-[#080d0c] px-4 py-10">
      <div aria-hidden="true" className="absolute inset-x-0 top-0 h-80 bg-[radial-gradient(ellipse_at_top,rgba(136,240,200,0.12),transparent_65%)]" />
      <section aria-labelledby="admin-login-heading" className="relative w-full max-w-md rounded-[2rem] border border-white/10 bg-[#111816]/95 p-6 shadow-2xl shadow-black/40 sm:p-8">
        <div className="grid size-12 place-items-center rounded-2xl bg-[#88f0c8]/12 text-[#88f0c8]">
          <ShieldCheck aria-hidden="true" className="size-6" />
        </div>
        <p className="mt-6 text-xs font-bold uppercase tracking-[0.22em] text-[#88f0c8]">Protected workspace</p>
        <h1 id="admin-login-heading" className="mt-2 text-3xl font-extrabold tracking-tight text-white">MusiCue control room</h1>
        <p className="mt-3 leading-7 text-[#a9b3b0]">Enter the single administrator password. Sessions expire after 12 hours.</p>

        <form className="mt-7" data-hydrated={hydrated} onSubmit={submit}>
          <label htmlFor="admin-password" className="text-sm font-bold text-[#d7dfdc]">Administrator password</label>
          <div className="relative mt-2">
            <KeyRound aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-[#74807c]" />
            <input
              ref={passwordInput}
              id="admin-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="min-h-14 w-full rounded-2xl border border-white/12 bg-black/20 py-3 pl-12 pr-4 text-base text-white outline-none transition focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
            />
          </div>
          {error ? <p role="alert" className="mt-4 rounded-xl border border-[#ff7c78]/30 bg-[#ff7c78]/10 p-3 text-sm text-[#ffaaa7]">{error}</p> : null}
          <button type="submit" disabled={!hydrated || busy} className="mt-6 min-h-14 w-full rounded-2xl bg-[#88f0c8] px-5 font-extrabold text-[#07100d] hover:bg-[#a3f5d7] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]">
            {busy ? "Verifying…" : "Enter control room"}
          </button>
        </form>

        <p className="mt-6 text-xs leading-5 text-[#74807c]">Login attempts are limited. The password is never stored in the browser.</p>
      </section>
    </main>
  );
}
