import "server-only";

import path from "node:path";
import { serializeVerifiedYouTubeViewCount } from "@/lib/catalog/youtube-provenance";
import type { PublishValidationReport } from "@/types/game";

type AdminSongRecord = {
  id: string;
  slug?: string;
  title: string;
  releaseYear: number | null;
  album?: string | null;
  externalUrl?: string | null;
  youtubeVideoId?: string | null;
  youtubeViewCount?: bigint | null;
  youtubeViewsUpdatedAt?: Date | null;
  youtubeViewsVerified?: boolean;
  artworkPath?: string | null;
  demo?: boolean;
  artist: { name: string; aliases?: Array<{ value: string }> };
  answerVariants?: Array<{ value: string }>;
  genres?: Array<{ genre: { label: string } }>;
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
    validFrom?: Date | null;
    validUntil?: Date | null;
  } | null;
  arrangements?: Array<unknown>;
};

export function adminSongDto(song: AdminSongRecord) {
  const artworkUrl = song.artworkPath
    ? song.artworkPath.startsWith("/") || /^https?:\/\//u.test(song.artworkPath)
      ? song.artworkPath
      : `/api/admin/artwork/${encodeURIComponent(song.id)}`
    : null;
  const youtubeViewsVerified = song.demo !== true && song.youtubeViewsVerified === true;
  const youtubeViewCount = serializeVerifiedYouTubeViewCount({
    demo: song.demo ?? false,
    youtubeViewsVerified,
    youtubeViewCount: song.youtubeViewCount ?? null,
  });
  return {
    id: song.id,
    slug: song.slug,
    title: song.title,
    artist: song.artist.name,
    releaseYear: song.releaseYear,
    album: song.album ?? null,
    externalUrl: song.externalUrl ?? null,
    youtubeVideoId: song.youtubeVideoId ?? null,
    youtubeViewCount,
    youtubeViewsUpdatedAt: youtubeViewCount
      ? song.youtubeViewsUpdatedAt?.toISOString() ?? null
      : null,
    youtubeViewsVerified,
    artworkUrl,
    hasArtwork: Boolean(song.artworkPath),
    aliases: song.answerVariants?.map((variant) => variant.value) ?? [],
    artistAliases: song.artist.aliases?.map((alias) => alias.value) ?? [],
    answerVariants: song.answerVariants?.map((variant) => variant.value) ?? [],
    genres: song.genres?.map((item) => item.genre.label) ?? [],
    rightsStatus: song.rights?.status ?? "RIGHTS_UNKNOWN",
    rights: song.rights ? {
      status: song.rights.status,
      sourceUrl: song.rights.sourceUrl ?? null,
      sourceLabel: song.rights.sourceLabel ?? null,
      jurisdiction: song.rights.jurisdiction ?? null,
      creatorOwner: song.rights.creatorOwner ?? null,
      arranger: song.rights.arranger ?? null,
      rationale: song.rights.rationale ?? null,
      licensor: song.rights.licensor ?? null,
      evidence: song.rights.evidence ?? null,
      validFrom: song.rights.validFrom?.toISOString() ?? null,
      validUntil: song.rights.validUntil?.toISOString() ?? null,
    } : null,
    arrangements: song.arrangements?.length ?? 0,
  };
}

type AdminArrangementRecord = {
  id: string;
  status: string;
  difficulty: string;
  song: {
    title: string;
    demo: boolean;
    artist: { name: string };
    rights?: { status: string } | null;
    genres?: Array<{ genre: { label: string } }>;
  };
  revisions: Array<{
    id: string;
    revisionNumber: number;
    syncConfirmedAt: Date | null;
    stems: Array<{
      id: string;
      slot: number;
      instrument: string;
      label: string;
      trimStartMs: number;
      trimEndMs: number | null;
      mediaAsset: {
        storageKey: string;
        durationMs: number;
        sampleRate: number;
        bytes: number;
        checksumSha256: string;
      };
    }>;
    hints: Array<{ id: string; type: string; content: string; penalty: number; position: number }>;
    validationReports: Array<{ valid: boolean; checkedAt: Date; issuesJson: string }>;
  }>;
};

function reportDto(report: AdminArrangementRecord["revisions"][number]["validationReports"][number] | undefined): PublishValidationReport | undefined {
  if (!report) return undefined;
  try {
    return { valid: report.valid, checkedAt: report.checkedAt.toISOString(), issues: JSON.parse(report.issuesJson) as PublishValidationReport["issues"] };
  } catch {
    return { valid: false, checkedAt: report.checkedAt.toISOString(), issues: [{ code: "INVALID_REPORT", message: "Stored validation report could not be decoded." }] };
  }
}

export function adminArrangementSummaryDto(arrangement: AdminArrangementRecord) {
  const revision = arrangement.revisions[0];
  const validation = reportDto(revision?.validationReports[0]);
  return {
    id: arrangement.id,
    songTitle: arrangement.song.title,
    artist: arrangement.song.artist.name,
    difficulty: arrangement.difficulty,
    stemCount: revision?.stems.length ?? 0,
    revision: revision?.revisionNumber ?? 0,
    status: arrangement.status,
    validation: validation ? (validation.valid ? "Valid" : `${validation.issues.length} issues`) : "Not checked",
    demonstration: arrangement.song.demo,
  };
}

export function adminArrangementDetailDto(arrangement: AdminArrangementRecord) {
  const revision = arrangement.revisions[0];
  return {
    id: arrangement.id,
    songTitle: arrangement.song.title,
    artist: arrangement.song.artist.name,
    status: arrangement.status,
    revision: revision?.revisionNumber ?? 0,
    difficulty: arrangement.difficulty,
    genres: arrangement.song.genres?.map((item) => item.genre.label) ?? [],
    trimStartMs: revision?.stems[0]?.trimStartMs ?? 0,
    trimEndMs: revision?.stems[0]?.trimEndMs ?? null,
    synchronizationConfirmed: Boolean(revision?.syncConfirmedAt),
    stems: revision?.stems.map((stem) => ({
      id: stem.id,
      slot: stem.slot,
      instrument: stem.instrument,
      label: stem.label,
      filename: path.basename(stem.mediaAsset.storageKey),
      durationMs: stem.mediaAsset.durationMs,
      sampleRate: stem.mediaAsset.sampleRate,
      bytes: stem.mediaAsset.bytes,
      checksum: stem.mediaAsset.checksumSha256,
      previewUrl: `/api/admin/media/${encodeURIComponent(stem.id)}`,
    })) ?? [],
    hints: revision?.hints.map((hint) => ({
      id: hint.id,
      type: hint.type,
      content: hint.content,
      penalty: hint.penalty,
    })) ?? [],
    validation: reportDto(revision?.validationReports[0]),
    rightsStatus: arrangement.song.rights?.status ?? "RIGHTS_UNKNOWN",
  };
}

type AdminPackRecord = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  published: boolean;
  items: Array<{
    revisionId: string;
    position: number;
    revision: { arrangement: { id: string; song: { title: string; artist: { name: string } } } };
  }>;
};

export function adminPackDto(pack: AdminPackRecord) {
  return {
    id: pack.id,
    slug: pack.slug,
    name: pack.title,
    description: pack.description,
    status: pack.published ? "PUBLISHED" : "DRAFT",
    itemCount: pack.items.length,
    items: pack.items.map((item) => ({
      id: item.revisionId,
      arrangementId: item.revision.arrangement.id,
      title: item.revision.arrangement.song.title,
      artist: item.revision.arrangement.song.artist.name,
      position: item.position,
    })),
  };
}
