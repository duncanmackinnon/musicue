"use client";

import { AlertCircle, CheckCircle2, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export function adminApiError(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object") return fallback;
  const error = "error" in payload ? payload.error : undefined;
  if (typeof error === "string" && error) return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message) return message;
  }
  if ("message" in payload && typeof payload.message === "string") {
    return payload.message;
  }
  return fallback;
}

export function AdminPageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-5 border-b border-white/10 pb-7">
      <div className="max-w-3xl">
        <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#88f0c8]">{eyebrow}</p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">{title}</h1>
        <p className="mt-3 max-w-2xl leading-7 text-[#9da8a4]">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
    </header>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const good = ["PUBLISHED", "VALID", "READY", "ACTIVE"].includes(status.toUpperCase());
  const warning = ["DRAFT", "QUARANTINE", "PENDING"].includes(status.toUpperCase());
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide ${good ? "border-[#88f0c8]/25 bg-[#88f0c8]/8 text-[#a3f5d7]" : warning ? "border-[#f4ba65]/25 bg-[#f4ba65]/8 text-[#ffd38f]" : "border-[#ff7c78]/25 bg-[#ff7c78]/8 text-[#ffaaa7]"}`}>
      {good ? <CheckCircle2 aria-hidden="true" className="size-3.5" /> : <AlertCircle aria-hidden="true" className="size-3.5" />}
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function AdminLoading({ label = "Loading…" }: { label?: string }) {
  return <div className="grid min-h-64 place-items-center rounded-[2rem] border border-white/10 bg-[#101715]"><p className="inline-flex items-center gap-2 text-sm text-[#9da8a4]"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> {label}</p></div>;
}

export function AdminEmpty({ title, detail }: { title: string; detail: string }) {
  return <div className="rounded-[2rem] border border-dashed border-white/15 bg-[#101715] px-6 py-16 text-center"><p className="font-bold text-white">{title}</p><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#8e9a96]">{detail}</p></div>;
}

export function useAdminResource<T>(url: string) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const reload = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const response = await fetch(url, { cache: "no-store" });
      const payload = (await response.json().catch(() => undefined)) as T | undefined;
      if (!response.ok) throw new Error(adminApiError(payload, "The admin service could not load this data."));
      setData(payload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The admin service could not load this data.");
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    let active = true;
    fetch(url, { cache: "no-store" })
      .then(async (response) => {
        const payload = (await response.json().catch(() => undefined)) as T | undefined;
        if (!response.ok) {
          throw new Error(adminApiError(payload, "The admin service could not load this data."));
        }
        if (active) setData(payload);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(
            reason instanceof Error
              ? reason.message
              : "The admin service could not load this data.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [url]);
  return { data, loading, error, reload, setData };
}

export function AdminError({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="rounded-2xl border border-[#ff7c78]/30 bg-[#ff7c78]/8 p-4 text-sm text-[#ffaaa7]">
      <p>{message}</p>
      {retry ? <button type="button" onClick={retry} className="mt-3 min-h-10 rounded-lg border border-[#ff7c78]/30 px-3 font-bold hover:bg-[#ff7c78]/10 focus-visible:outline-2 focus-visible:outline-[#59d9f7]">Try again</button> : null}
    </div>
  );
}
