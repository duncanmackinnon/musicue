import "server-only";

import { productConfig } from "@/config/product";
import { validatePublication } from "@/lib/catalog/publication";
import { adminArrangementDetailDto } from "@/lib/server/admin-dto";
import { database } from "@/lib/server/db";
import type { Prisma } from "@/lib/server/generated/sqlite/client";
import { mediaStorage } from "@/lib/server/storage";
import { inspectPcmWav } from "@/lib/server/wav";
import type { PublishIssue } from "@/types/game";

export const adminArrangementInclude = {
  song: { include: { artist: true, rights: true, genres: { include: { genre: true } } } },
  revisions: {
    include: {
      stems: { include: { mediaAsset: true }, orderBy: { slot: "asc" } },
      hints: { orderBy: { position: "asc" } },
      validationReports: { orderBy: { checkedAt: "desc" } },
    },
    orderBy: { revisionNumber: "desc" },
  },
} satisfies Prisma.ArrangementInclude;

export type AdminArrangementRecord = Prisma.ArrangementGetPayload<{ include: typeof adminArrangementInclude }>;

type StoredStemRecord = {
  mediaAsset: {
    storageKey: string;
    bytes: number;
    checksumSha256: string;
    sampleRate: number;
    frameCount: number;
    durationMs: number;
  };
};

export async function validateStoredStemAssets(stems: readonly StoredStemRecord[]): Promise<PublishIssue[]> {
  const mediaIssues: PublishIssue[] = [];
  const storage = mediaStorage();
  for (const [index, stem] of stems.entries()) {
    try {
      const stored = await storage.get(stem.mediaAsset.storageKey);
      if (!stored) {
        mediaIssues.push({
          code: "MEDIA_UNAVAILABLE",
          field: `stems.${index}`,
          message: "The private stem object could not be found.",
        });
        continue;
      }
      if (stored.size > productConfig.limits.maxStemBytes) {
        mediaIssues.push({
          code: "STEM_SIZE",
          field: `stems.${index}`,
          message: "The stored stem exceeds the 50 MB limit.",
        });
        continue;
      }
      const bytes = stored.body instanceof Uint8Array
        ? stored.body
        : new Uint8Array(await new Response(stored.body).arrayBuffer());
      const inspected = inspectPcmWav(bytes);
      const recorded = stem.mediaAsset;
      if (
        inspected.bytes !== recorded.bytes
        || inspected.checksumSha256 !== recorded.checksumSha256
        || inspected.sampleRate !== recorded.sampleRate
        || inspected.frameCount !== recorded.frameCount
        || inspected.durationMs !== recorded.durationMs
      ) {
        mediaIssues.push({
          code: "MEDIA_INTEGRITY",
          field: `stems.${index}`,
          message: "The stored WAV no longer matches its verified metadata and checksum.",
        });
      }
    } catch (error) {
      mediaIssues.push({
        code: "INVALID_WAV",
        field: `stems.${index}`,
        message: error instanceof Error ? error.message : "The private stem is not a valid PCM WAV.",
      });
    }
  }
  return mediaIssues;
}

export async function loadAdminArrangement(id: string): Promise<AdminArrangementRecord | null> {
  const db = await database();
  return db.arrangement.findUnique({ where: { id }, include: adminArrangementInclude });
}

export async function adminArrangementDtoById(id: string) {
  const arrangement = await loadAdminArrangement(id);
  return arrangement ? adminArrangementDetailDto(arrangement) : null;
}

export async function validateAdminArrangement(id: string) {
  const arrangement = await loadAdminArrangement(id);
  const revision = arrangement?.revisions[0];
  if (!arrangement || !revision) return null;
  const report = validatePublication({
    rights: arrangement.song.rights,
    catalogue: {
      releaseYear: arrangement.song.releaseYear,
      youtubeVideoId: arrangement.song.youtubeVideoId,
      youtubeViewCount: arrangement.song.youtubeViewCount,
      youtubeViewsVerified: arrangement.song.youtubeViewsVerified,
      demo: arrangement.song.demo,
    },
    sourceFingerprint: revision.sourceFingerprint,
    syncConfirmedAt: revision.syncConfirmedAt,
    stems: revision.stems.map((stem) => ({
      slot: stem.slot,
      bytes: stem.mediaAsset.bytes,
      sampleRate: stem.mediaAsset.sampleRate,
      durationMs: stem.mediaAsset.durationMs,
      checksumSha256: stem.mediaAsset.checksumSha256,
      trimStartMs: stem.trimStartMs,
      trimEndMs: stem.trimEndMs,
    })),
  });
  const mediaIssues = await validateStoredStemAssets(revision.stems);
  if (mediaIssues.length) {
    report.issues.push(...mediaIssues);
    report.valid = false;
  }
  const db = await database();
  await db.validationReport.create({
    data: {
      revisionId: revision.id,
      valid: report.valid,
      checkedAt: new Date(report.checkedAt),
      issuesJson: JSON.stringify(report.issues),
    },
  });
  return { arrangement, revision, report };
}
