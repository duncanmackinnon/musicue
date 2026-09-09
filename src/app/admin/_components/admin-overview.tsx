"use client";

import { CalendarCheck2, Disc3, FileWarning, Library, PackageOpen } from "lucide-react";
import Link from "next/link";
import { AdminError, AdminPageHeader, useAdminResource } from "./admin-ui";

type Overview = {
  counts?: {
    songs?: number;
    arrangements?: number;
    published?: number;
    packs?: number;
    blocked?: number;
  };
  nextDaily?: { dateKey: string; title?: string; status?: string } | null;
};

const cards = [
  { key: "songs", label: "Songs", icon: Library, href: "/admin/catalog" },
  { key: "arrangements", label: "Arrangements", icon: Disc3, href: "/admin/arrangements" },
  { key: "packs", label: "Packs", icon: PackageOpen, href: "/admin/packs" },
  { key: "blocked", label: "Blocked", icon: FileWarning, href: "/admin/arrangements" },
] as const;

export function AdminOverview() {
  const { data, error, reload } = useAdminResource<Overview>("/api/admin/overview");

  return (
    <div>
      <AdminPageHeader eyebrow="Control room" title="Publishing at a glance" description="Review the rights-cleared catalogue, clear validation issues, assemble packs, and keep the daily schedule collision-free." />
      {error ? <div className="mt-6"><AdminError message={error} retry={reload} /></div> : null}
      <section aria-label="Catalogue summary" className="mt-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <Link key={card.key} href={card.href} className="group rounded-2xl border border-white/10 bg-[#101715] p-5 transition hover:border-[#88f0c8]/25 hover:bg-[#121c19] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">
              <div className="flex items-start justify-between gap-4">
                <span className="grid size-11 place-items-center rounded-xl bg-white/5 text-[#88f0c8]"><Icon aria-hidden="true" className="size-5" /></span>
                <span className="text-3xl font-extrabold tabular-nums text-white">{data?.counts?.[card.key] ?? "—"}</span>
              </div>
              <p className="mt-5 text-sm font-bold text-[#a9b3b0] group-hover:text-white">{card.label}</p>
            </Link>
          );
        })}
      </section>

      <div className="mt-7 grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <section aria-labelledby="next-daily-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-6">
          <div className="flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-xl bg-[#88f0c8]/10 text-[#88f0c8]"><CalendarCheck2 aria-hidden="true" className="size-5" /></span>
            <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#8e9a96]">UTC rollover</p><h2 id="next-daily-heading" className="mt-1 text-xl font-extrabold text-white">Next daily puzzle</h2></div>
          </div>
          {data?.nextDaily ? (
            <div className="mt-7 rounded-2xl border border-white/10 bg-black/20 p-5">
              <p className="text-2xl font-extrabold text-white">{data.nextDaily.title ?? "Protected arrangement"}</p>
              <p className="mt-2 text-sm text-[#9da8a4]">Scheduled for <time dateTime={data.nextDaily.dateKey}>{data.nextDaily.dateKey}</time></p>
            </div>
          ) : (
            <div className="mt-7 rounded-2xl border border-dashed border-[#f4ba65]/25 bg-[#f4ba65]/5 p-5"><p className="font-bold text-[#ffd38f]">No upcoming puzzle found</p><p className="mt-2 text-sm leading-6 text-[#9da8a4]">Add a validated published revision to an open UTC date.</p></div>
          )}
          <Link href="/admin/schedule" className="mt-5 inline-flex min-h-12 items-center rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-[#59d9f7]">Open schedule</Link>
        </section>

        <section aria-labelledby="release-check-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-6">
          <h2 id="release-check-heading" className="text-xl font-extrabold text-white">Release checklist</h2>
          <ul className="mt-5 space-y-3 text-sm text-[#a9b3b0]">
            {["Rights record permits public use", "Revision validation is current", "Stem synchronization is confirmed", "At least three hints are configured", "Schedule date has no collision"].map((item, index) => (
              <li key={item} className="flex gap-3 rounded-xl bg-black/20 p-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#88f0c8]/10 text-xs font-extrabold text-[#88f0c8]">{index + 1}</span><span className="pt-0.5 leading-5">{item}</span></li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
