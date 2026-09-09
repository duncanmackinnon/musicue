"use client";

import { FormEvent, useMemo, useState } from "react";
import { ImageUp, Layers3, Pencil, Plus, RefreshCw, Save, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { adminApiError, AdminEmpty, AdminError, AdminLoading, AdminPageHeader, StatusBadge, useAdminResource } from "./admin-ui";

type CatalogSong = {
  id: string;
  slug?: string;
  title: string;
  artist: string;
  releaseYear?: number | null;
  album?: string | null;
  externalUrl?: string | null;
  youtubeVideoId?: string | null;
  youtubeViewCount?: string | null;
  youtubeViewsUpdatedAt?: string | null;
  youtubeViewsVerified?: boolean;
  artworkUrl?: string | null;
  hasArtwork?: boolean;
  aliases?: string[];
  artistAliases?: string[];
  answerVariants?: string[];
  genres?: string[];
  rightsStatus?: string;
  rights?: {
    status: string;
    sourceUrl?: string | null;
    sourceLabel?: string | null;
    jurisdiction?: string | null;
    creatorOwner?: string | null;
    arranger?: string | null;
    rationale?: string | null;
    licensor?: string | null;
    evidence?: string | null;
    validFrom?: string | null;
    validUntil?: string | null;
  } | null;
  arrangements?: number;
};

type CatalogResponse = { songs?: CatalogSong[]; items?: CatalogSong[] };

export function CatalogManager() {
  const router = useRouter();
  const { data, loading, error, reload } = useAdminResource<CatalogResponse>("/api/admin/catalog");
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string>();
  const [creatingArrangement, setCreatingArrangement] = useState<string>();
  const [refreshingYoutube, setRefreshingYoutube] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const songs = useMemo(() => data?.songs ?? data?.items ?? [], [data?.items, data?.songs]);
  const editingSong = songs.find((song) => song.id === editingId);
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return songs;
    return songs.filter((song) => `${song.title} ${song.artist}`.toLocaleLowerCase().includes(term));
  }, [query, songs]);

  async function createSong(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMutationError(undefined);
    const form = new FormData(event.currentTarget);
    const payload = {
      title: String(form.get("title") ?? ""),
      artist: String(form.get("artist") ?? ""),
      releaseYear: Number(form.get("releaseYear")) || undefined,
      youtubeVideoId: String(form.get("youtubeVideoId") ?? "").trim() || undefined,
      aliases: String(form.get("answerVariants") ?? "").split("\n").map((item) => item.trim()).filter(Boolean),
      artistAliases: String(form.get("artistAliases") ?? "").split("\n").map((item) => item.trim()).filter(Boolean),
      rights: {
        status: String(form.get("rightsStatus") ?? "RIGHTS_UNKNOWN"),
        creatorOwner: String(form.get("creatorOwner") ?? "") || undefined,
        sourceLabel: String(form.get("sourceLabel") ?? "") || undefined,
        jurisdiction: String(form.get("jurisdiction") ?? ""),
        rationale: String(form.get("rationale") ?? ""),
      },
    };
    try {
      const response = await fetch("/api/admin/catalog", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(adminApiError(result, "The song could not be created."));
      event.currentTarget.reset();
      setShowCreate(false);
      await reload();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The song could not be created.");
    } finally {
      setBusy(false);
    }
  }

  async function createArrangement(songId: string) {
    setCreatingArrangement(songId);
    setMutationError(undefined);
    try {
      const response = await fetch("/api/admin/arrangements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ songId, difficulty: "MEDIUM" }),
      });
      const result = await response.json().catch(() => undefined) as { id?: string } | undefined;
      if (!response.ok || !result?.id) throw new Error(adminApiError(result, "The draft arrangement could not be created."));
      router.push(`/admin/arrangements/${encodeURIComponent(result.id)}`);
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The draft arrangement could not be created.");
      setCreatingArrangement(undefined);
    }
  }

  async function updateSong(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingSong) return;
    setBusy(true);
    setMutationError(undefined);
    const form = new FormData(event.currentTarget);
    const nullable = (name: string) => String(form.get(name) ?? "").trim() || null;
    const lines = (name: string) => String(form.get(name) ?? "").split("\n").map((value) => value.trim()).filter(Boolean);
    const payload = {
      title: String(form.get("title") ?? ""),
      artist: String(form.get("artist") ?? ""),
      slug: String(form.get("slug") ?? ""),
      releaseYear: Number(form.get("releaseYear")) || null,
      album: nullable("album"),
      externalUrl: nullable("externalUrl"),
      youtubeVideoId: nullable("youtubeVideoId"),
      answerVariants: lines("answerVariants"),
      artistAliases: lines("artistAliases"),
      genres: String(form.get("genres") ?? "").split(",").map((value) => value.trim()).filter(Boolean),
      rights: {
        status: String(form.get("rightsStatus") ?? "RIGHTS_UNKNOWN"),
        sourceUrl: nullable("sourceUrl"),
        sourceLabel: nullable("sourceLabel"),
        jurisdiction: nullable("jurisdiction"),
        creatorOwner: nullable("creatorOwner"),
        arranger: nullable("arranger"),
        rationale: nullable("rationale"),
        licensor: nullable("licensor"),
        evidence: nullable("evidence"),
        validFrom: nullable("validFrom"),
        validUntil: nullable("validUntil"),
      },
    };
    try {
      const response = await fetch(`/api/admin/catalog/${encodeURIComponent(editingSong.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(adminApiError(result, "The catalogue entry could not be updated."));
      await reload();
      setEditingId(undefined);
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "The catalogue entry could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshYoutubeViews(song: CatalogSong) {
    setRefreshingYoutube(song.id);
    setMutationError(undefined);
    try {
      const response = await fetch(`/api/admin/catalog/${encodeURIComponent(song.id)}/youtube`, {
        method: "POST",
      });
      const result = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(adminApiError(result, "YouTube views could not be refreshed."));
      await reload();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "YouTube views could not be refreshed.");
    } finally {
      setRefreshingYoutube(undefined);
    }
  }

  async function uploadArtwork(song: CatalogSong, files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    setMutationError(undefined);
    try {
      const tokenResponse = await fetch("/api/admin/artwork/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ songId: song.id, filename: file.name, contentType: file.type, size: file.size }),
      });
      const grant = await tokenResponse.json() as {
        provider?: string;
        handleUploadUrl?: string;
        pathname?: string;
        uploadUrl?: string;
        clientPayload?: string;
        uploadToken?: string;
        token?: string;
      };
      if (!tokenResponse.ok || !grant.pathname || !grant.uploadToken) {
        throw new Error(adminApiError(grant, "Artwork upload could not be authorized."));
      }
      if (grant.provider === "blob") {
        if (!grant.handleUploadUrl || !grant.clientPayload) {
          throw new Error("The private Blob upload grant is incomplete.");
        }
        const { uploadPresigned } = await import("@vercel/blob/client");
        await uploadPresigned(grant.pathname, file, {
          access: "private",
          handleUploadUrl: grant.handleUploadUrl,
          clientPayload: grant.clientPayload,
          multipart: true,
        });
      } else {
        if (!grant.uploadUrl) throw new Error("The artwork upload destination is missing.");
        const uploadResponse = await fetch(grant.uploadUrl, {
          method: "PUT",
          body: file,
          headers: { authorization: `Bearer ${grant.token ?? grant.uploadToken}`, "content-type": file.type },
        });
        if (!uploadResponse.ok) throw new Error("Artwork bytes could not be uploaded.");
      }
      const attachResponse = await fetch(`/api/admin/catalog/${encodeURIComponent(song.id)}/artwork`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadToken: grant.uploadToken }),
      });
      const attached = await attachResponse.json().catch(() => undefined);
      if (!attachResponse.ok) throw new Error(adminApiError(attached, "Artwork could not be attached."));
      await reload();
    } catch (reason) {
      setMutationError(reason instanceof Error ? reason.message : "Artwork could not be uploaded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <AdminPageHeader
        eyebrow="Metadata and answers"
        title="Song catalogue"
        description="Manage public display metadata, explicit artist aliases, exact accepted answers, genres, and rights evidence. Player search never receives these variants."
        actions={<button type="button" onClick={() => { setEditingId(undefined); setShowCreate((value) => !value); }} className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-4 text-sm font-extrabold text-[#07100d] hover:bg-[#a3f5d7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><Plus aria-hidden="true" className="size-4" /> Add song</button>}
      />

      {showCreate ? (
        <form onSubmit={createSong} className="mt-7 rounded-[2rem] border border-[#88f0c8]/20 bg-[#101715] p-5 sm:p-7">
          <h2 className="text-xl font-extrabold text-white">New catalogue song</h2>
          <p className="mt-2 text-sm leading-6 text-[#9da8a4]">Aliases and accepted answers are one value per line. Duplicate normalized variants are rejected.</p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminField label="Title" name="title" required />
            <AdminField label="Display artist" name="artist" required />
            <AdminField label="Release year" name="releaseYear" type="number" min="1000" max="2100" />
            <YoutubeVideoIdField id="create-youtube-video-id" />
            <AdminTextArea label="Artist aliases" name="artistAliases" placeholder="Alternate performer spelling" />
            <AdminTextArea label="Accepted answer variants" name="answerVariants" placeholder="Title\nTitle by Artist" />
            <label className="grid content-start gap-2 text-sm font-bold text-[#d7dfdc]">Rights status<select name="rightsStatus" defaultValue="PUBLIC_DOMAIN" className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-base text-white outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"><option>ORIGINAL</option><option>PUBLIC_DOMAIN</option><option>LICENSED</option><option>INTERNAL_TESTING</option><option>RIGHTS_UNKNOWN</option></select></label>
            <AdminField label="Creator / owner / arranger" name="creatorOwner" />
            <AdminField label="Source" name="sourceLabel" />
            <AdminField label="Jurisdiction" name="jurisdiction" placeholder="United States" />
            <div className="sm:col-span-2 xl:col-span-3"><AdminTextArea label="Rights rationale or licence evidence" name="rationale" /></div>
          </div>
          {mutationError ? <div className="mt-5"><AdminError message={mutationError} /></div> : null}
          <div className="mt-6 flex flex-wrap gap-3"><button type="submit" disabled={busy} className="min-h-12 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]">{busy ? "Saving…" : "Create song"}</button><button type="button" onClick={() => setShowCreate(false)} className="min-h-12 rounded-xl border border-white/12 px-5 text-sm font-bold text-[#d7dfdc] hover:bg-white/5">Cancel</button></div>
        </form>
      ) : null}
      {editingSong ? (
        <form key={editingSong.id} onSubmit={updateSong} className="mt-7 rounded-[2rem] border border-[#59d9f7]/20 bg-[#101715] p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#59d9f7]">Editing catalogue entry</p><h2 className="mt-2 text-xl font-extrabold text-white">{editingSong.title}</h2><p className="mt-2 text-sm leading-6 text-[#9da8a4]">Explicit answer and artist aliases remain row-backed and are never sent to active players.</p></div>
            <div className="flex flex-wrap gap-2">
              <input id={`artwork-${editingSong.id}`} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" disabled={busy} onChange={(event) => void uploadArtwork(editingSong, event.target.files)} className="sr-only" />
              <label htmlFor={`artwork-${editingSong.id}`} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#59d9f7]"><ImageUp aria-hidden="true" className="size-4" />{editingSong.hasArtwork ? "Replace cover" : "Upload cover"}</label>
              <button type="button" onClick={() => setEditingId(undefined)} className="min-h-11 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5">Close</button>
            </div>
          </div>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminField label="Title" name="title" required defaultValue={editingSong.title} />
            <AdminField label="Display artist" name="artist" required defaultValue={editingSong.artist} />
            <AdminField label="URL slug" name="slug" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" defaultValue={editingSong.slug} />
            <AdminField label="Release year" name="releaseYear" type="number" min="1000" max="3000" defaultValue={editingSong.releaseYear ?? ""} />
            <AdminField label="Album" name="album" defaultValue={editingSong.album ?? ""} />
            <AdminField label="Official URL" name="externalUrl" type="url" defaultValue={editingSong.externalUrl ?? ""} />
            <YoutubeVideoIdField id={`youtube-video-id-${editingSong.id}`} defaultValue={editingSong.youtubeVideoId ?? ""} />
            <YoutubeMetadataPanel
              song={editingSong}
              refreshing={refreshingYoutube === editingSong.id}
              disabled={busy || Boolean(refreshingYoutube)}
              onRefresh={() => void refreshYoutubeViews(editingSong)}
            />
            <AdminField label="Genres (comma separated)" name="genres" required defaultValue={editingSong.genres?.join(", ") ?? "Other"} />
            <AdminTextArea label="Artist aliases" name="artistAliases" defaultValue={editingSong.artistAliases?.join("\n")} placeholder="One alias per line" />
            <AdminTextArea label="Accepted answers" name="answerVariants" defaultValue={editingSong.answerVariants?.join("\n")} placeholder="One exact variant per line" />
            <label className="grid content-start gap-2 text-sm font-bold text-[#d7dfdc]">Rights status<select name="rightsStatus" defaultValue={editingSong.rights?.status ?? editingSong.rightsStatus ?? "RIGHTS_UNKNOWN"} className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-base text-white outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"><option>ORIGINAL</option><option>PUBLIC_DOMAIN</option><option>LICENSED</option><option>INTERNAL_TESTING</option><option>RIGHTS_UNKNOWN</option></select></label>
            <AdminField label="Creator / owner" name="creatorOwner" defaultValue={editingSong.rights?.creatorOwner ?? ""} />
            <AdminField label="Arranger" name="arranger" defaultValue={editingSong.rights?.arranger ?? ""} />
            <AdminField label="Source URL" name="sourceUrl" type="url" defaultValue={editingSong.rights?.sourceUrl ?? ""} />
            <AdminField label="Source label" name="sourceLabel" defaultValue={editingSong.rights?.sourceLabel ?? ""} />
            <AdminField label="Jurisdiction" name="jurisdiction" defaultValue={editingSong.rights?.jurisdiction ?? ""} />
            <AdminField label="Licensor" name="licensor" defaultValue={editingSong.rights?.licensor ?? ""} />
            <AdminField label="Rights valid from" name="validFrom" type="date" defaultValue={editingSong.rights?.validFrom?.slice(0, 10) ?? ""} />
            <AdminField label="Rights valid until" name="validUntil" type="date" defaultValue={editingSong.rights?.validUntil?.slice(0, 10) ?? ""} />
            <div className="sm:col-span-2 xl:col-span-3"><AdminTextArea label="Rationale / evidence" name="rationale" defaultValue={editingSong.rights?.rationale ?? ""} /><div className="mt-4"><AdminTextArea label="Licence evidence" name="evidence" defaultValue={editingSong.rights?.evidence ?? ""} /></div></div>
          </div>
          <button type="submit" disabled={busy} className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#88f0c8] px-5 text-sm font-extrabold text-[#07100d] disabled:opacity-50"><Save aria-hidden="true" className="size-4" />{busy ? "Saving…" : "Save catalogue entry"}</button>
        </form>
      ) : null}
      {!showCreate && mutationError ? <div className="mt-5"><AdminError message={mutationError} /></div> : null}

      <div className="mt-7 flex items-center gap-3 rounded-2xl border border-white/10 bg-[#101715] p-3">
        <Search aria-hidden="true" className="ml-2 size-5 text-[#74807c]" />
        <label htmlFor="catalog-search" className="sr-only">Search catalogue</label>
        <input id="catalog-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title or artist" className="min-h-12 min-w-0 flex-1 bg-transparent px-2 text-base text-white outline-none placeholder:text-[#65706d]" />
      </div>

      {error ? <div className="mt-6"><AdminError message={error} retry={reload} /></div> : null}
      {loading ? <div className="mt-6"><AdminLoading label="Loading catalogue…" /></div> : null}
      {!loading && filtered.length === 0 ? <div className="mt-6"><AdminEmpty title="No matching songs" detail="Create the first song or clear the current search." /></div> : null}
      {filtered.length > 0 ? (
        <div className="mt-6 overflow-hidden rounded-[2rem] border border-white/10 bg-[#101715]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[64rem] border-collapse text-left">
              <thead className="border-b border-white/10 bg-black/15 text-xs uppercase tracking-[0.14em] text-[#74807c]"><tr><th className="px-5 py-4 font-bold">Song</th><th className="px-5 py-4 font-bold">Year</th><th className="px-5 py-4 font-bold">Official views</th><th className="px-5 py-4 font-bold">Rights</th><th className="px-5 py-4 font-bold">Answers</th><th className="px-5 py-4 text-right font-bold">Arrangements</th><th className="px-5 py-4 text-right font-bold">Action</th></tr></thead>
              <tbody className="divide-y divide-white/8">
                {filtered.map((song) => (
                  <tr key={song.id} className="hover:bg-white/[0.025]">
                    <td className="px-5 py-4"><p className="font-extrabold text-white">{song.title}</p><p className="mt-1 text-sm text-[#8e9a96]">{song.artist}</p></td>
                    <td className="px-5 py-4 text-sm tabular-nums text-[#a9b3b0]">{song.releaseYear ?? "—"}</td>
                    <td className="px-5 py-4"><YoutubeViewCount value={song.youtubeViewCount} /></td>
                    <td className="px-5 py-4"><StatusBadge status={song.rightsStatus ?? "RIGHTS_UNKNOWN"} /></td>
                    <td className="px-5 py-4 text-sm text-[#a9b3b0]">{song.answerVariants?.length ?? 0} variants</td>
                    <td className="px-5 py-4 text-right font-extrabold tabular-nums text-white">{song.arrangements ?? 0}</td>
                    <td className="px-5 py-4">
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => { setShowCreate(false); setEditingId(song.id); }} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/12 px-3 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><Pencil aria-hidden="true" className="size-4" />Edit</button>
                        <button type="button" disabled={Boolean(creatingArrangement)} onClick={() => void createArrangement(song.id)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/12 px-3 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"><Layers3 aria-hidden="true" className="size-4" />{creatingArrangement === song.id ? "Creating…" : "New arrangement"}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatYoutubeViewCount(value?: string | null): { compact: string; exact: string } | null {
  if (!value || !/^\d+$/u.test(value)) return null;
  try {
    const count = BigInt(value);
    return {
      compact: new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(count),
      exact: new Intl.NumberFormat("en-US").format(count),
    };
  } catch {
    return null;
  }
}

function formatYoutubeUpdatedAt(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function YoutubeVideoIdField({ id, defaultValue }: { id: string; defaultValue?: string }) {
  const hintId = `${id}-hint`;
  return (
    <label className="grid content-start gap-2 text-sm font-bold text-[#d7dfdc]">
      YouTube source video ID
      <input
        id={id}
        name="youtubeVideoId"
        type="text"
        minLength={11}
        maxLength={11}
        pattern="[A-Za-z0-9_-]{11}"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={hintId}
        defaultValue={defaultValue}
        className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 font-mono text-base text-white outline-none placeholder:text-[#65706d] focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
      />
      <span id={hintId} className="text-xs font-normal leading-5 text-[#8e9a96]">
        The 11-character ID from the exact video whose public views should be counted.
      </span>
    </label>
  );
}

function YoutubeMetadataPanel({
  song,
  refreshing,
  disabled,
  onRefresh,
}: {
  song: CatalogSong;
  refreshing: boolean;
  disabled: boolean;
  onRefresh: () => void;
}) {
  const views = formatYoutubeViewCount(song.youtubeViewCount);
  const updatedAt = formatYoutubeUpdatedAt(song.youtubeViewsUpdatedAt);
  const headingId = `youtube-views-${song.id}`;
  const statusId = `${headingId}-status`;

  return (
    <section aria-labelledby={headingId} className="rounded-xl border border-white/12 bg-black/20 p-4 sm:col-span-2 xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div id={statusId} aria-live="polite" aria-busy={refreshing}>
          <h3 id={headingId} className="text-xs font-bold tracking-[0.12em] text-[#8e9a96] uppercase">
            YouTube video views
          </h3>
          <p
            className="mt-1 font-display text-2xl font-extrabold tabular-nums text-white"
            aria-label={views ? `${views.exact} YouTube video views` : undefined}
            title={views ? `${views.exact} YouTube video views` : undefined}
          >
            {views?.compact ?? "Not refreshed"}
          </p>
          <p className="mt-1 text-xs leading-5 text-[#8e9a96]">
            {song.youtubeViewsVerified && updatedAt && song.youtubeViewsUpdatedAt ? (
              <time dateTime={song.youtubeViewsUpdatedAt}>Updated {updatedAt}</time>
            ) : song.youtubeVideoId ? (
              "No API refresh has been completed."
            ) : (
              "Save a YouTube source video ID before refreshing."
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={!song.youtubeVideoId || disabled}
          aria-describedby={statusId}
          onClick={onRefresh}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/12 px-4 text-sm font-bold text-[#d7dfdc] hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
        >
          <RefreshCw aria-hidden="true" className={`size-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />
          {refreshing ? "Refreshing…" : "Refresh saved views"}
        </button>
      </div>
    </section>
  );
}

function YoutubeViewCount({ value }: { value?: string | null }) {
  const views = formatYoutubeViewCount(value);
  if (!views) return <span className="text-sm text-[#74807c]">—</span>;
  return (
    <span
      className="font-extrabold tabular-nums text-white"
      aria-label={`${views.exact} YouTube video views`}
      title={`${views.exact} YouTube video views`}
    >
      {views.compact}
    </span>
  );
}

function AdminField({ label, name, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; name: string }) {
  return <label className="grid content-start gap-2 text-sm font-bold text-[#d7dfdc]">{label}<input name={name} {...props} className="min-h-12 rounded-xl border border-white/12 bg-black/20 px-4 text-base text-white outline-none placeholder:text-[#65706d] focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35" /></label>;
}

function AdminTextArea({ label, name, placeholder, defaultValue }: { label: string; name: string; placeholder?: string; defaultValue?: string }) {
  return <label className="grid content-start gap-2 text-sm font-bold text-[#d7dfdc]">{label}<textarea name={name} placeholder={placeholder} defaultValue={defaultValue} rows={4} className="rounded-xl border border-white/12 bg-black/20 px-4 py-3 text-base text-white outline-none placeholder:text-[#65706d] focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35" /></label>;
}
