"use client";

import { CalendarDays, Plus, Save, Trash2 } from "lucide-react";
import { FormEvent, useState } from "react";
import { adminApiError, AdminEmpty, AdminError, AdminLoading, AdminPageHeader, StatusBadge, useAdminResource } from "./admin-ui";

type ScheduleEntry = { id: string; dateKey: string; puzzleNumber?: number; arrangementId?: string; title?: string; artist?: string; status?: string };
type ArrangementOption = { id: string; title: string; artist?: string; revision?: number };
type ScheduleResponse = { schedule?: ScheduleEntry[]; items?: ScheduleEntry[]; availableArrangements?: ArrangementOption[] };

export function ScheduleManager() {
  const { data, loading, error, reload } = useAdminResource<ScheduleResponse>("/api/admin/schedule");
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string>();
  const entries = [...(data?.schedule ?? data?.items ?? [])].sort((left, right) => left.dateKey.localeCompare(right.dateKey));

  async function request(init: RequestInit) {
    setBusy(true); setMutationError(undefined);
    try {
      const response = await fetch("/api/admin/schedule", { ...init, headers: { "content-type": "application/json", ...init.headers } });
      const payload = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(adminApiError(payload, response.status === 409 ? "That UTC date is already occupied." : "The schedule could not be updated."));
      await reload(); return true;
    } catch (reason) { setMutationError(reason instanceof Error ? reason.message : "The schedule could not be updated."); return false; }
    finally { setBusy(false); }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const ok = await request({ method: "POST", body: JSON.stringify({ dateKey: form.get("dateKey"), revisionId: form.get("revisionId"), published: true }) });
    if (ok) { element.reset(); setShowAdd(false); }
  }

  return <div><AdminPageHeader eyebrow="Canonical timezone · UTC" title="Daily schedule" description="Assign exactly one immutable published revision per UTC date. Missing dates are allowed and do not break player streaks; collisions are rejected server-side." actions={<button type="button" onClick={() => setShowAdd((value) => !value)} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d]"><Plus aria-hidden="true" className="size-4" /> Schedule puzzle</button>} />
    {showAdd ? <form onSubmit={add} className="mt-7 grid gap-4 rounded-[2rem] border border-[#88f0c8]/20 bg-[#101715] p-5 sm:grid-cols-[0.6fr_1.4fr_auto] sm:items-end sm:p-7"><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">UTC date<input type="date" name="dateKey" required className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Published arrangement<select name="revisionId" required className="min-h-12 min-w-0 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-white outline-none focus:border-[#59d9f7]"><option value="">Choose a revision</option>{data?.availableArrangements?.map((item) => <option key={item.id} value={item.id}>{item.title}{item.artist ? ` — ${item.artist}` : ""} · r{item.revision ?? 1}</option>)}</select></label><button type="submit" disabled={busy} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-50"><Save aria-hidden="true" className="size-4" /> Assign</button></form> : null}
    {mutationError ? <div className="mt-5"><AdminError message={mutationError} /></div> : null}{error ? <div className="mt-6"><AdminError message={error} retry={reload} /></div> : null}{loading ? <div className="mt-6"><AdminLoading label="Loading daily schedule…" /></div> : null}{!loading && entries.length === 0 ? <div className="mt-6"><AdminEmpty title="No daily puzzles scheduled" detail="Assign a validated, published revision to a UTC date." /></div> : null}
    {entries.length > 0 ? <section aria-labelledby="schedule-list-heading" className="mt-7 overflow-hidden rounded-[2rem] border border-white/10 bg-[#101715]"><div className="border-b border-white/10 p-5 sm:p-6"><h2 id="schedule-list-heading" className="flex items-center gap-2 text-xl font-extrabold text-white"><CalendarDays aria-hidden="true" className="size-5 text-[#88f0c8]" /> Published calendar</h2></div><ol className="divide-y divide-white/8">{entries.map((entry) => <li key={entry.id} className="grid gap-3 p-5 sm:grid-cols-[10rem_1fr_auto] sm:items-center"><div><time dateTime={entry.dateKey} className="font-extrabold tabular-nums text-white">{entry.dateKey}</time><p className="mt-1 text-xs text-[#74807c]">Daily #{entry.puzzleNumber ?? "—"}</p></div><div className="min-w-0"><p className="truncate font-bold text-white">{entry.title ?? "Protected arrangement"}</p><p className="mt-1 truncate text-sm text-[#8e9a96]">{entry.artist ?? ""}</p></div><div className="flex items-center justify-between gap-3 sm:justify-end"><StatusBadge status={entry.status ?? "PUBLISHED"} /><button type="button" disabled={busy} onClick={() => { if (window.confirm(`Remove the puzzle scheduled for ${entry.dateKey}?`)) void request({ method: "DELETE", body: JSON.stringify({ id: entry.id, dateKey: entry.dateKey }) }); }} aria-label={`Remove puzzle scheduled for ${entry.dateKey}`} className="grid size-11 place-items-center rounded-xl text-[#9da8a4] hover:bg-[#ff7c78]/8 hover:text-[#ffaaa7] disabled:opacity-40"><Trash2 aria-hidden="true" className="size-4" /></button></div></li>)}</ol></section> : null}</div>;
}
