"use client";

import { Layers3, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AdminEmpty, AdminError, AdminLoading, AdminPageHeader, StatusBadge, useAdminResource } from "./admin-ui";

type ArrangementRow = {
  id: string;
  title?: string;
  songTitle?: string;
  artist?: string;
  difficulty?: string;
  stemCount?: number;
  revision?: number;
  status?: string;
  validation?: string;
  demonstration?: boolean;
};

type ArrangementResponse = { arrangements?: ArrangementRow[]; items?: ArrangementRow[] };

export function ArrangementList() {
  const { data, loading, error, reload } = useAdminResource<ArrangementResponse>("/api/admin/arrangements");
  const [status, setStatus] = useState("ALL");
  const arrangements = (data?.arrangements ?? data?.items ?? []).filter((item) => status === "ALL" || (item.status ?? "DRAFT") === status);

  return (
    <div>
      <AdminPageHeader
        eyebrow="Progressive mixes"
        title="Arrangements"
        description="Upload synchronized WAV layers, preview progressive mixes, validate rights and metadata, then publish an immutable revision."
        actions={<Link href="/admin/catalog" className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] hover:bg-[#a3f5d7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><Plus aria-hidden="true" className="size-4" /> Create from song</Link>}
      />

      <div className="mt-7 flex flex-wrap gap-2" role="group" aria-label="Filter arrangements by status">
        {["ALL", "DRAFT", "READY", "PUBLISHED", "BLOCKED"].map((item) => <button key={item} type="button" onClick={() => setStatus(item)} aria-pressed={status === item} className={`min-h-11 rounded-xl border px-4 text-xs font-extrabold tracking-wide focus-visible:outline-2 focus-visible:outline-[#59d9f7] ${status === item ? "border-[#88f0c8]/35 bg-[#88f0c8]/12 text-[#a3f5d7]" : "border-white/10 text-[#8e9a96] hover:bg-white/5 hover:text-white"}`}>{item}</button>)}
      </div>

      {error ? <div className="mt-6"><AdminError message={error} retry={reload} /></div> : null}
      {loading ? <div className="mt-6"><AdminLoading label="Loading arrangements…" /></div> : null}
      {!loading && arrangements.length === 0 ? <div className="mt-6"><AdminEmpty title="No arrangements in this view" detail="Create one from a catalogue song or choose another status." /></div> : null}
      {arrangements.length > 0 ? (
        <div className="mt-6 grid gap-4 xl:grid-cols-2">
          {arrangements.map((arrangement) => (
            <Link key={arrangement.id} href={`/admin/arrangements/${encodeURIComponent(arrangement.id)}`} className="group grid grid-cols-[auto_1fr_auto] items-start gap-4 rounded-2xl border border-white/10 bg-[#101715] p-5 transition hover:border-[#88f0c8]/25 hover:bg-[#121c19] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">
              <span className="grid size-12 place-items-center rounded-xl bg-white/5 text-[#88f0c8]"><Layers3 aria-hidden="true" className="size-5" /></span>
              <div className="min-w-0"><p className="truncate font-extrabold text-white">{arrangement.songTitle ?? arrangement.title ?? "Untitled arrangement"}</p><p className="mt-1 truncate text-sm text-[#8e9a96]">{arrangement.artist ?? "Unknown artist"}</p><div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs text-[#8e9a96]"><span>{arrangement.stemCount ?? 0} layers</span><span>Revision {arrangement.revision ?? 0}</span><span>{arrangement.difficulty ?? "Unrated"}</span>{arrangement.demonstration ? <span className="text-[#59d9f7]">Demo</span> : null}</div></div>
              <div className="flex flex-col items-end gap-2"><StatusBadge status={arrangement.status ?? "DRAFT"} />{arrangement.validation ? <span className="text-xs text-[#8e9a96]">{arrangement.validation}</span> : null}</div>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
