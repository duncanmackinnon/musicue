"use client";

import { ArrowDown, ArrowUp, PackageOpen, Plus, Save, X } from "lucide-react";
import { FormEvent, useState } from "react";
import { adminApiError, AdminEmpty, AdminError, AdminLoading, AdminPageHeader, StatusBadge, useAdminResource } from "./admin-ui";

type PackItem = { id: string; arrangementId?: string; title: string; artist?: string; position: number };
type AdminPack = { id: string; slug: string; name: string; description?: string; status?: string; items?: PackItem[]; itemCount?: number };
type AvailableArrangement = { id: string; arrangementId: string; title: string; artist: string; revision: number };
type PackResponse = { packs?: AdminPack[]; items?: AdminPack[]; availableArrangements?: AvailableArrangement[] };

export function PackManager() {
  const { data, loading, error, reload } = useAdminResource<PackResponse>("/api/admin/packs");
  const [selectedId, setSelectedId] = useState<string>();
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string>();
  const [arrangementToAdd, setArrangementToAdd] = useState("");
  const packs = data?.packs ?? data?.items ?? [];
  const selected = packs.find((pack) => pack.id === selectedId) ?? packs[0];

  async function request(url: string, init: RequestInit) {
    setBusy(true);
    setMutationError(undefined);
    try {
      const response = await fetch(url, { ...init, headers: { "content-type": "application/json", ...init.headers } });
      const payload = (await response.json().catch(() => undefined)) as { id?: string } | undefined;
      if (!response.ok) throw new Error(adminApiError(payload, "The pack could not be updated."));
      await reload();
      if (payload?.id) setSelectedId(payload.id);
      return true;
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The pack could not be updated.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createPack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const ok = await request("/api/admin/packs", { method: "POST", body: JSON.stringify({ name: form.get("name"), slug: form.get("slug"), description: form.get("description") }) });
    if (ok) { formElement.reset(); setShowCreate(false); }
  }

  async function moveItem(item: PackItem, direction: -1 | 1) {
    if (!selected) return;
    await request(`/api/admin/packs/${encodeURIComponent(selected.id)}/items/reorder`, { method: "PATCH", body: JSON.stringify({ itemId: item.id, direction }) });
  }

  async function replaceItems(revisionIds: string[]) {
    if (!selected) return;
    await request("/api/admin/packs", {
      method: "POST",
      body: JSON.stringify({
        slug: selected.slug,
        name: selected.name,
        description: selected.description,
        revisionIds,
      }),
    });
  }

  async function addItem() {
    if (!selected || !arrangementToAdd) return;
    const current = selected.items?.map((item) => item.id) ?? [];
    await replaceItems([...current, arrangementToAdd]);
    setArrangementToAdd("");
  }

  return (
    <div>
      <AdminPageHeader eyebrow="Sequential practice" title="Puzzle packs" description="Build ordered collections for sequential practice and local party decks. Only published, validated arrangement revisions may enter a public pack." actions={<button type="button" onClick={() => setShowCreate((value) => !value)} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d]"><Plus aria-hidden="true" className="size-4" /> New pack</button>} />
      {showCreate ? <form onSubmit={createPack} className="mt-7 grid gap-4 rounded-[2rem] border border-[#88f0c8]/20 bg-[#101715] p-5 sm:grid-cols-2 sm:p-7"><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Name<input name="name" required className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">URL slug<input name="slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="chart-hits-1990s" className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc] sm:col-span-2">Description<textarea name="description" rows={3} className="rounded-xl border border-white/12 bg-black/20 px-4 py-3 text-white outline-none focus:border-[#59d9f7]" /></label><div className="flex gap-3 sm:col-span-2"><button type="submit" disabled={busy} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-50"><Save aria-hidden="true" className="size-4" /> Create pack</button><button type="button" onClick={() => setShowCreate(false)} className="min-h-12 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc]">Cancel</button></div></form> : null}
      {mutationError ? <div className="mt-5"><AdminError message={mutationError} /></div> : null}
      {error ? <div className="mt-6"><AdminError message={error} retry={reload} /></div> : null}
      {loading ? <div className="mt-6"><AdminLoading label="Loading packs…" /></div> : null}
      {!loading && packs.length === 0 ? <div className="mt-6"><AdminEmpty title="No packs yet" detail="Create a collection, then add published arrangements in the order players should encounter them." /></div> : null}
      {packs.length > 0 ? <div className="mt-7 grid gap-6 xl:grid-cols-[0.7fr_1.3fr]"><nav aria-label="Puzzle packs" className="space-y-3">{packs.map((pack) => <button key={pack.id} type="button" onClick={() => setSelectedId(pack.id)} className={`w-full rounded-2xl border p-5 text-left transition focus-visible:outline-2 focus-visible:outline-[#59d9f7] ${selected?.id === pack.id ? "border-[#88f0c8]/30 bg-[#88f0c8]/8" : "border-white/10 bg-[#101715] hover:bg-[#121c19]"}`}><div className="flex items-start justify-between gap-3"><span className="grid size-11 place-items-center rounded-xl bg-white/5 text-[#88f0c8]"><PackageOpen aria-hidden="true" className="size-5" /></span><StatusBadge status={pack.status ?? "DRAFT"} /></div><p className="mt-4 font-extrabold text-white">{pack.name}</p><p className="mt-1 text-xs text-[#74807c]">/{pack.slug} · {pack.itemCount ?? pack.items?.length ?? 0} puzzles</p></button>)}</nav>{selected ? <section aria-labelledby="pack-order-heading" className="rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#88f0c8]">/{selected.slug}</p><h2 id="pack-order-heading" className="mt-2 text-2xl font-extrabold text-white">{selected.name}</h2><p className="mt-2 max-w-xl text-sm leading-6 text-[#9da8a4]">{selected.description || "No description yet."}</p></div><button type="button" disabled={busy || !selected.items?.length} onClick={() => void request(`/api/admin/packs/${encodeURIComponent(selected.id)}/publish`, { method: "POST", body: "{}" })} className="min-h-12 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] disabled:opacity-40">Publish pack</button></div><div className="mt-6 grid gap-3 rounded-2xl border border-white/10 bg-black/20 p-4 sm:grid-cols-[1fr_auto]"><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Add published arrangement<select value={arrangementToAdd} onChange={(event) => setArrangementToAdd(event.target.value)} className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-white outline-none focus:border-[#59d9f7]"><option value="">Choose an arrangement</option>{(data?.availableArrangements ?? []).filter((item) => !selected.items?.some((existing) => existing.id === item.id)).map((item) => <option key={item.id} value={item.id}>{item.title} — {item.artist} · r{item.revision}</option>)}</select></label><button type="button" disabled={busy || !arrangementToAdd} onClick={() => void addItem()} className="min-h-12 self-end rounded-xl border border-[#88f0c8]/30 px-4 text-sm font-extrabold text-[#a3f5d7] disabled:opacity-40"><Plus aria-hidden="true" className="mr-2 inline size-4" />Add</button></div><ol className="mt-6 space-y-3">{[...(selected.items ?? [])].sort((a, b) => a.position - b.position).map((item, index, items) => <li key={item.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-3"><span className="grid size-11 place-items-center rounded-xl bg-white/5 font-extrabold text-[#88f0c8]">{index + 1}</span><div className="min-w-0"><p className="truncate font-bold text-white">{item.title}</p><p className="mt-1 truncate text-xs text-[#74807c]">{item.artist}</p></div><div className="flex"><button type="button" disabled={busy || index === 0} onClick={() => void moveItem(item, -1)} aria-label={`Move ${item.title} up`} className="grid size-11 place-items-center rounded-xl text-[#a9b3b0] hover:bg-white/5 disabled:opacity-30"><ArrowUp aria-hidden="true" className="size-4" /></button><button type="button" disabled={busy || index === items.length - 1} onClick={() => void moveItem(item, 1)} aria-label={`Move ${item.title} down`} className="grid size-11 place-items-center rounded-xl text-[#a9b3b0] hover:bg-white/5 disabled:opacity-30"><ArrowDown aria-hidden="true" className="size-4" /></button><button type="button" disabled={busy} onClick={() => void replaceItems(items.filter((candidate) => candidate.id !== item.id).map((candidate) => candidate.id))} aria-label={`Remove ${item.title} from pack`} className="grid size-11 place-items-center rounded-xl text-[#ffaaa7] hover:bg-[#ff7c78]/8 disabled:opacity-30"><X aria-hidden="true" className="size-4" /></button></div></li>)}</ol>{!selected.items?.length ? <div className="mt-6 rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center text-sm text-[#8e9a96]">No arrangements in this pack yet.</div> : null}</section> : null}</div> : null}
    </div>
  );
}
