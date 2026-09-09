"use client";

import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  FileAudio,
  GripVertical,
  LoaderCircle,
  Play,
  Plus,
  Save,
  Send,
  ShieldCheck,
  UploadCloud,
  AudioWaveform,
  X,
} from "lucide-react";
import Link from "next/link";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { productConfig } from "@/config/product";
import { WebAudioBackend } from "@/lib/audio";
import type { PublishValidationReport } from "@/types/game";
import { adminApiError, AdminError, AdminLoading, StatusBadge, useAdminResource } from "./admin-ui";

type AdminStem = {
  id: string;
  slot: number;
  instrument: string;
  label: string;
  filename?: string;
  durationMs?: number;
  sampleRate?: number;
  bytes?: number;
  checksum?: string;
  previewUrl?: string;
};

type AdminHint = { id?: string; type: string; content: string; penalty: number };

type ArrangementDetail = {
  id: string;
  songTitle?: string;
  artist?: string;
  status?: string;
  revision?: number;
  difficulty?: string;
  genres?: string[];
  trimStartMs?: number;
  trimEndMs?: number;
  synchronizationConfirmed?: boolean;
  stems?: AdminStem[];
  hints?: AdminHint[];
  validation?: PublishValidationReport;
  rightsStatus?: string;
};

type UploadGrant = {
  provider?: "filesystem" | "blob";
  uploadUrl?: string;
  url?: string;
  handleUploadUrl?: string;
  clientPayload?: string;
  token?: string;
  key?: string;
  pathname?: string;
};

export function ArrangementEditor({ arrangementId }: { arrangementId: string }) {
  const endpoint = `/api/admin/arrangements/${encodeURIComponent(arrangementId)}`;
  const { data, loading, error, reload, setData } = useAdminResource<ArrangementDetail>(endpoint);
  const [tab, setTab] = useState<"LAYERS" | "METADATA" | "HINTS" | "VALIDATION">("LAYERS");
  const [busy, setBusy] = useState<string>();
  const [mutationError, setMutationError] = useState<string>();
  const [uploadProgress, setUploadProgress] = useState<string>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewAudioRef = useRef<WebAudioBackend | null>(null);

  useEffect(
    () => () => {
      void previewAudioRef.current?.dispose();
    },
    [],
  );

  const stems = useMemo(() => [...(data?.stems ?? [])].sort((left, right) => left.slot - right.slot), [data?.stems]);
  const canAddStem = stems.length < productConfig.limits.maxStems;

  async function mutate(path: string, init: RequestInit, action: string) {
    setBusy(action);
    setMutationError(undefined);
    try {
      const response = await fetch(`${endpoint}${path}`, {
        ...init,
        headers: { "content-type": "application/json", ...init.headers },
      });
      const payload = (await response.json().catch(() => undefined)) as ArrangementDetail | undefined;
      if (!response.ok) throw new Error(adminApiError(payload, "The arrangement could not be updated."));
      if (payload?.id) setData(payload);
      else await reload();
      return true;
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The arrangement could not be updated.");
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  async function moveStem(stem: AdminStem, direction: -1 | 1) {
    await mutate("/stems/reorder", { method: "PATCH", body: JSON.stringify({ stemId: stem.id, direction }) }, `move-${stem.id}`);
  }

  async function previewPrefix(count: number, onlyStem?: AdminStem) {
    const playable = onlyStem
      ? [onlyStem]
      : stems.slice(0, count).filter((stem) => stem.previewUrl);
    if (!playable.length || playable.some((stem) => !stem.previewUrl)) return;
    setBusy("preview");
    setMutationError(undefined);
    try {
      await previewAudioRef.current?.dispose();
      const backend = new WebAudioBackend({ pauseWhenDocumentHidden: true });
      previewAudioRef.current = backend;
      for (const [index, stem] of playable.entries()) {
        const loaded = index === 0
          ? await backend.loadInitialStem(stem.slot, stem.previewUrl!)
          : await backend.revealStem(stem.slot, stem.previewUrl!);
        if (!loaded) throw new Error(backend.getState().error ?? "An admin preview layer could not be loaded.");
      }
      await backend.play();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The preview could not be played.");
    } finally {
      setBusy(undefined);
    }
  }

  async function uploadFiles(files: FileList | null) {
    if (!files?.length || !canAddStem) return;
    const selected = Array.from(files).slice(0, productConfig.limits.maxStems - stems.length);
    const invalid = selected.find((file) => !file.name.toLocaleLowerCase().endsWith(".wav") || file.size > productConfig.limits.maxStemBytes);
    if (invalid) {
      setMutationError(`${invalid.name} must be a WAV no larger than 50 MB.`);
      return;
    }
    setBusy("upload");
    setMutationError(undefined);
    try {
      for (const [index, file] of selected.entries()) {
        setUploadProgress(`Uploading ${index + 1} of ${selected.length}: ${file.name}`);
        const grantResponse = await fetch("/api/admin/uploads/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ arrangementId, filename: file.name, contentType: file.type || "audio/wav", size: file.size }),
        });
        const grant = (await grantResponse.json().catch(() => undefined)) as UploadGrant | undefined;
        if (!grantResponse.ok || !grant) throw new Error(adminApiError(grant, "An upload grant could not be issued."));
        let uploaded: { key?: string; pathname?: string; url?: string } | undefined;
        if (grant.provider === "blob") {
          if (!grant.handleUploadUrl || !grant.pathname || !grant.clientPayload) {
            throw new Error("The private Blob upload grant is incomplete.");
          }
          const { uploadPresigned } = await import("@vercel/blob/client");
          uploaded = await uploadPresigned(grant.pathname, file, {
            access: "private",
            contentType: "audio/wav",
            handleUploadUrl: grant.handleUploadUrl,
            clientPayload: grant.clientPayload,
            multipart: true,
          });
        } else {
          const uploadUrl = grant.uploadUrl ?? grant.url;
          if (!uploadUrl) throw new Error("The upload grant did not include a destination.");
          const uploadResponse = await fetch(uploadUrl, {
            method: "PUT",
            body: file,
            headers: grant.token ? { authorization: `Bearer ${grant.token}`, "content-type": file.type || "audio/wav" } : { "content-type": file.type || "audio/wav" },
          });
          if (!uploadResponse.ok) throw new Error(`${file.name} could not be uploaded.`);
          uploaded = (await uploadResponse.json().catch(() => undefined)) as
            | { key?: string; pathname?: string; url?: string }
            | undefined;
        }
        const attachResponse = await fetch(`${endpoint}/stems`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ filename: file.name, bytes: file.size, storageKey: uploaded?.key ?? uploaded?.pathname ?? grant.key ?? grant.pathname, quarantineUrl: uploaded?.url }),
        });
        const attached = await attachResponse.json().catch(() => undefined);
        if (!attachResponse.ok) throw new Error(adminApiError(attached, `${file.name} was uploaded but could not be attached.`));
      }
      await reload();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The upload failed.");
    } finally {
      setBusy(undefined);
      setUploadProgress(undefined);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  if (loading) return <AdminLoading label="Opening arrangement…" />;
  if (error || !data) return <AdminError message={error ?? "Arrangement not found."} retry={reload} />;

  return (
    <div>
      <Link href="/admin/arrangements" className="inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-bold text-[#9da8a4] hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><ArrowLeft aria-hidden="true" className="size-4" /> All arrangements</Link>
      <header className="mt-5 flex flex-wrap items-end justify-between gap-5 border-b border-white/10 pb-7">
        <div><p className="text-xs font-bold uppercase tracking-[0.22em] text-[#88f0c8]">Revision {data.revision ?? 0}</p><h1 className="mt-2 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">{data.songTitle ?? "Untitled arrangement"}</h1><p className="mt-2 text-[#9da8a4]">{data.artist ?? "Unknown artist"}</p></div>
        <div className="flex flex-wrap items-center gap-3"><StatusBadge status={data.status ?? "DRAFT"} /><button type="button" disabled={Boolean(busy)} onClick={() => void mutate("/validate", { method: "POST", body: "{}" }, "validate")} className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><ShieldCheck aria-hidden="true" className="size-4" /> Validate</button><button type="button" disabled={Boolean(busy) || data.validation?.valid !== true} onClick={() => void mutate("/publish", { method: "POST", body: JSON.stringify({ expectedRevision: data.revision }) }, "publish")} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><Send aria-hidden="true" className="size-4" /> Publish revision</button></div>
      </header>

      <div className="mt-6 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Arrangement editor sections">
        {(["LAYERS", "METADATA", "HINTS", "VALIDATION"] as const).map((item) => <button key={item} role="tab" aria-selected={tab === item} type="button" onClick={() => setTab(item)} className={`min-h-11 shrink-0 rounded-xl border px-4 text-xs font-extrabold tracking-wide focus-visible:outline-2 focus-visible:outline-[#59d9f7] ${tab === item ? "border-[#88f0c8]/35 bg-[#88f0c8]/12 text-[#a3f5d7]" : "border-white/10 text-[#8e9a96] hover:bg-white/5 hover:text-white"}`}>{item}</button>)}
      </div>
      {mutationError ? <div className="mt-5"><AdminError message={mutationError} /></div> : null}

      {tab === "LAYERS" ? (
        <section aria-labelledby="layers-heading" className="mt-6 grid gap-6 xl:grid-cols-[1.15fr_0.85fr]">
          <div className="rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7">
            <div className="flex flex-wrap items-start justify-between gap-4"><div><h2 id="layers-heading" className="text-xl font-extrabold text-white">Reveal order</h2><p className="mt-2 text-sm leading-6 text-[#9da8a4]">Two to six 44.1 kHz WAV files, aligned from timeline zero.</p></div><input ref={fileInputRef} id="stem-upload" type="file" accept=".wav,audio/wav" multiple disabled={!canAddStem || busy === "upload"} onChange={(event) => void uploadFiles(event.target.files)} className="sr-only" /><label htmlFor="stem-upload" aria-disabled={!canAddStem} className={`inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#59d9f7] ${!canAddStem ? "pointer-events-none opacity-40" : "hover:bg-[#a3f5d7]"}`}><UploadCloud aria-hidden="true" className="size-4" /> Add WAV layers</label></div>
            {uploadProgress ? <p aria-live="polite" className="mt-5 inline-flex items-center gap-2 text-sm text-[#a3f5d7]"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> {uploadProgress}</p> : null}
            <ol className="mt-6 space-y-3">
              {stems.map((stem, index) => (
                <li key={stem.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-3 sm:grid-cols-[auto_auto_1fr_auto]">
                  <GripVertical aria-hidden="true" className="hidden size-5 text-[#56615e] sm:block" />
                  <span className="grid size-11 place-items-center rounded-xl bg-[#88f0c8]/10 font-extrabold text-[#88f0c8]">{index + 1}</span>
                  <div className="min-w-0"><p className="truncate font-extrabold text-white">{stem.label || stem.instrument || stem.filename || `Layer ${index + 1}`}</p><p className="mt-1 truncate text-xs text-[#74807c]">{stem.filename ?? "Private media"}{stem.durationMs ? ` · ${(stem.durationMs / 1000).toFixed(2)}s` : ""}{stem.sampleRate ? ` · ${(stem.sampleRate / 1000).toFixed(1)} kHz` : ""}</p></div>
                  <div className="flex gap-1"><button type="button" disabled={index === 0 || busy === `move-${stem.id}`} onClick={() => void moveStem(stem, -1)} aria-label={`Move ${stem.label || `layer ${index + 1}`} up`} className="grid size-11 place-items-center rounded-xl text-[#a9b3b0] hover:bg-white/5 hover:text-white disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><ArrowUp aria-hidden="true" className="size-4" /></button><button type="button" disabled={index === stems.length - 1 || busy === `move-${stem.id}`} onClick={() => void moveStem(stem, 1)} aria-label={`Move ${stem.label || `layer ${index + 1}`} down`} className="grid size-11 place-items-center rounded-xl text-[#a9b3b0] hover:bg-white/5 hover:text-white disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><ArrowDown aria-hidden="true" className="size-4" /></button>{stem.previewUrl ? <button type="button" disabled={busy === "preview"} aria-label={`Preview ${stem.label || `layer ${index + 1}`}`} onClick={() => void previewPrefix(1, stem)} className="grid size-11 place-items-center rounded-xl text-[#88f0c8] hover:bg-[#88f0c8]/8 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#59d9f7]"><Play aria-hidden="true" className="size-4 fill-current" /></button> : null}</div>
                </li>
              ))}
            </ol>
            {stems.length === 0 ? <div className="mt-6 rounded-2xl border border-dashed border-white/15 px-5 py-12 text-center"><FileAudio aria-hidden="true" className="mx-auto size-8 text-[#65706d]" /><p className="mt-3 font-bold text-white">No WAV layers yet</p></div> : null}
          </div>
          <div className="space-y-6">
            <section className="rounded-[2rem] border border-white/10 bg-[#101715] p-6"><AudioWaveform aria-hidden="true" className="size-6 text-[#88f0c8]" /><h2 className="mt-4 text-xl font-extrabold text-white">Progressive preview</h2><p className="mt-2 text-sm leading-6 text-[#9da8a4]">Listen to each prefix from one shared Web Audio clock. Preview grants stay private and expire.</p><div className="mt-5 grid grid-cols-3 gap-2">{stems.map((stem, index) => <button key={stem.id} type="button" disabled={busy === "preview" || stems.slice(0, index + 1).some((item) => !item.previewUrl)} onClick={() => void previewPrefix(index + 1)} className="min-h-12 rounded-xl border border-white/12 text-sm font-extrabold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#59d9f7]">1–{index + 1}</button>)}</div></section>
            <section className="rounded-[2rem] border border-white/10 bg-[#101715] p-6"><h2 className="text-xl font-extrabold text-white">Synchronization confirmation</h2><p className="mt-2 text-sm leading-6 text-[#9da8a4]">Duration and sample-rate checks cannot prove musical alignment. Listen before confirming.</p><label className="mt-5 flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-black/20 p-4"><input type="checkbox" checked={data.synchronizationConfirmed ?? false} onChange={(event) => void mutate("/synchronization", { method: "PATCH", body: JSON.stringify({ confirmed: event.target.checked }) }, "sync")} className="size-5 accent-[#88f0c8]" /><span className="text-sm font-bold text-[#d7dfdc]">I manually confirmed every layer is synchronized</span></label></section>
          </div>
        </section>
      ) : null}

      {tab === "METADATA" ? <MetadataForm data={data} busy={Boolean(busy)} onSave={(payload) => mutate("", { method: "PATCH", body: JSON.stringify(payload) }, "metadata")} /> : null}
      {tab === "HINTS" ? <HintsEditor key={JSON.stringify(data.hints ?? [])} hints={data.hints ?? []} busy={Boolean(busy)} onSave={(hints) => mutate("/hints", { method: "PUT", body: JSON.stringify({ hints }) }, "hints")} /> : null}
      {tab === "VALIDATION" ? <ValidationPanel report={data.validation} rightsStatus={data.rightsStatus} onValidate={() => mutate("/validate", { method: "POST", body: "{}" }, "validate")} busy={busy === "validate"} /> : null}
    </div>
  );
}

function MetadataForm({ data, busy, onSave }: { data: ArrangementDetail; busy: boolean; onSave: (payload: unknown) => Promise<boolean> }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await onSave({ difficulty: form.get("difficulty"), genres: String(form.get("genres") ?? "").split(",").map((item) => item.trim()).filter(Boolean), trimStartMs: Number(form.get("trimStartMs")), trimEndMs: Number(form.get("trimEndMs")) });
  }
  return <form onSubmit={submit} className="mt-6 rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7"><h2 className="text-xl font-extrabold text-white">Arrangement metadata</h2><div className="mt-6 grid gap-5 sm:grid-cols-2"><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Difficulty<select name="difficulty" defaultValue={data.difficulty ?? "MEDIUM"} className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-white outline-none focus:border-[#59d9f7]"><option>EASY</option><option>MEDIUM</option><option>HARD</option></select></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Genres<input name="genres" defaultValue={data.genres?.join(", ")} placeholder="Classical, Folk" className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Trim start (ms)<input name="trimStartMs" type="number" min={0} defaultValue={data.trimStartMs ?? 0} className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-2 text-sm font-bold text-[#d7dfdc]">Trim end (ms)<input name="trimEndMs" type="number" min={0} defaultValue={data.trimEndMs ?? 24_000} className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-white outline-none focus:border-[#59d9f7]" /></label></div><button type="submit" disabled={busy} className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-50"><Save aria-hidden="true" className="size-4" /> Save metadata</button></form>;
}

function HintsEditor({ hints, busy, onSave }: { hints: AdminHint[]; busy: boolean; onSave: (hints: AdminHint[]) => Promise<boolean> }) {
  const [draft, setDraft] = useState<AdminHint[]>(hints.length ? hints : [{ type: "TEXT", content: "", penalty: 75 }, { type: "TEXT", content: "", penalty: 75 }, { type: "TEXT", content: "", penalty: 75 }]);
  return <section className="mt-6 rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7"><div className="flex flex-wrap justify-between gap-4"><div><h2 className="text-xl font-extrabold text-white">Ordered hints</h2><p className="mt-2 text-sm text-[#9da8a4]">Only the next authorized hint reaches an active attempt.</p></div><button type="button" disabled={draft.length >= 6} onClick={() => setDraft((current) => [...current, { type: "TEXT", content: "", penalty: 75 }])} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] disabled:opacity-40"><Plus aria-hidden="true" className="size-4" /> Add hint</button></div><ol className="mt-6 space-y-3">{draft.map((hint, index) => <li key={hint.id ?? index} className="grid gap-3 rounded-2xl border border-white/10 bg-black/20 p-4 sm:grid-cols-[auto_1fr_7rem_auto]"><span className="grid size-11 place-items-center rounded-xl bg-white/5 font-extrabold text-[#88f0c8]">{index + 1}</span><label className="grid gap-1 text-xs font-bold uppercase tracking-wide text-[#74807c]">Hint text<input value={hint.content} onChange={(event) => setDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, content: event.target.value } : item))} className="min-h-11 rounded-xl border border-white/12 bg-[#0b100f] px-3 text-base normal-case tracking-normal text-white outline-none focus:border-[#59d9f7]" /></label><label className="grid gap-1 text-xs font-bold uppercase tracking-wide text-[#74807c]">Penalty<input type="number" min={0} max={500} value={hint.penalty} onChange={(event) => setDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, penalty: Number(event.target.value) } : item))} className="min-h-11 rounded-xl border border-white/12 bg-[#0b100f] px-3 text-base tracking-normal text-white outline-none focus:border-[#59d9f7]" /></label><button type="button" disabled={draft.length <= 3} onClick={() => setDraft((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove hint ${index + 1}`} className="grid size-11 place-items-center self-end rounded-xl text-[#9da8a4] hover:bg-white/5 hover:text-white disabled:opacity-30"><X aria-hidden="true" className="size-4" /></button></li>)}</ol><button type="button" disabled={busy || draft.some((hint) => !hint.content.trim())} onClick={() => void onSave(draft)} className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-40"><Save aria-hidden="true" className="size-4" /> Save hints</button></section>;
}

function ValidationPanel({ report, rightsStatus, onValidate, busy }: { report?: PublishValidationReport; rightsStatus?: string; onValidate: () => Promise<boolean>; busy: boolean }) {
  return <section className="mt-6 rounded-[2rem] border border-white/10 bg-[#101715] p-5 sm:p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-extrabold text-white">Publication validation</h2><p className="mt-2 text-sm text-[#9da8a4]">Validation is revision-bound; any edit requires a fresh report.</p></div><button type="button" disabled={busy} onClick={() => void onValidate()} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] disabled:opacity-50">{busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <ShieldCheck aria-hidden="true" className="size-4" />} Run validation</button></div><div className="mt-6 flex items-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-4">{report?.valid ? <CheckCircle2 aria-hidden="true" className="size-6 text-[#88f0c8]" /> : <AlertTriangle aria-hidden="true" className="size-6 text-[#f4ba65]" />}<div><p className="font-extrabold text-white">{report ? (report.valid ? "Ready to publish" : `${report.issues.length} blockers`) : "Not checked"}</p><p className="mt-1 text-sm text-[#8e9a96]">Rights: {rightsStatus?.replaceAll("_", " ") ?? "not recorded"}</p></div></div>{report?.issues.length ? <ul className="mt-5 space-y-3">{report.issues.map((issue) => <li key={`${issue.code}-${issue.field ?? ""}`} className="rounded-xl border border-[#ff7c78]/20 bg-[#ff7c78]/5 p-4"><p className="font-bold text-[#ffaaa7]">{issue.message}</p><p className="mt-1 text-xs uppercase tracking-wide text-[#8e9a96]">{issue.code}{issue.field ? ` · ${issue.field}` : ""}</p></li>)}</ul> : null}</section>;
}
