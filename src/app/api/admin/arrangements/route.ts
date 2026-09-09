import type { NextRequest } from "next/server";
import { z } from "zod";
import { productConfig } from "@/config/product";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { randomToken } from "@/lib/server/crypto";
import { database } from "@/lib/server/db";
import { mediaStorageKind } from "@/lib/server/env";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { adminArrangementDetailDto, adminArrangementSummaryDto } from "@/lib/server/admin-dto";
import { mediaStorage } from "@/lib/server/storage";
import { inspectPcmWav, type WavMetadata } from "@/lib/server/wav";

export const runtime = "nodejs";

const stemSchema = z.object({
  slot: z.number().int().min(1).max(6),
  instrument: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  storageKey: z.string().trim().min(1).max(500),
});

const arrangementSchema = z.object({
  songId: z.string().min(1),
  difficulty: z.enum(["EASY", "MEDIUM", "HARD"]).default("MEDIUM"),
  durationMs: z.number().int().positive().default(24_000),
  stems: z.array(stemSchema).max(productConfig.limits.maxStems).default([]),
  hints: z.array(z.object({
    type: z.string().trim().min(1).max(50),
    content: z.string().trim().min(1).max(500),
    penalty: z.number().int().nonnegative().max(1000).default(75),
  })).max(10).default([]),
  syncConfirmed: z.boolean().default(false),
});

async function inspectStoredStem(storageKey: string): Promise<WavMetadata> {
  const stored = await mediaStorage().get(storageKey);
  if (!stored) throw new Error("MEDIA_UNAVAILABLE");
  if (stored.size > productConfig.limits.maxStemBytes) throw new Error("STEM_SIZE");
  const bytes = stored.body instanceof Uint8Array
    ? stored.body
    : new Uint8Array(await new Response(stored.body).arrayBuffer());
  const metadata = inspectPcmWav(bytes);
  if (metadata.bytes > productConfig.limits.maxStemBytes) throw new Error("STEM_SIZE");
  if (metadata.sampleRate !== 44_100) throw new Error("SAMPLE_RATE");
  return metadata;
}

export async function GET(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const db = await database();
  const rows = await db.arrangement.findMany({
    include: {
      song: { include: { artist: true, rights: true } },
      revisions: {
        include: { stems: { include: { mediaAsset: true } }, hints: true, validationReports: { orderBy: { checkedAt: "desc" }, take: 1 } },
        orderBy: { revisionNumber: "desc" },
      },
    },
    orderBy: { updatedAt: "desc" },
  });
  return noStoreJson({ arrangements: rows.map(adminArrangementSummaryDto) });
}

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = arrangementSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const input = parsed.data;
  const db = await database();
  const song = await db.song.findUnique({ where: { id: input.songId } });
  if (!song) return noStoreJson({ error: { code: "NOT_FOUND", message: "Song not found" } }, { status: 404 });
  const inspected: WavMetadata[] = [];
  for (const stem of input.stems) {
    try {
      inspected.push(await inspectStoredStem(stem.storageKey));
    } catch (error) {
      const code = error instanceof Error ? error.message : "INVALID_WAV";
      const message = code === "MEDIA_UNAVAILABLE"
        ? "A supplied stem could not be found in private storage"
        : code === "STEM_SIZE"
          ? "Each stem must be 50 MB or smaller"
          : code === "SAMPLE_RATE"
            ? "WAV stems must use a 44.1 kHz sample rate"
            : error instanceof Error
              ? error.message
              : "A supplied stem is not a valid PCM WAV";
      return noStoreJson({ error: { code, message } }, { status: code === "MEDIA_UNAVAILABLE" ? 404 : 422 });
    }
  }
  if (inspected.some((metadata) => Math.abs(metadata.durationMs - input.durationMs) > productConfig.limits.stemDurationToleranceMs)) {
    return noStoreJson({ error: { code: "DURATION_MISMATCH", message: "Every stem must match the arrangement duration within 50 ms" } }, { status: 422 });
  }
  const assets: Array<{ id: string }> = [];
  for (const [index, stem] of input.stems.entries()) {
    const metadata = inspected[index]!;
    const existingAsset = await db.mediaAsset.findUnique({
      where: { storageKey: stem.storageKey },
      include: { stems: { include: { revision: { select: { publishedAt: true } } } } },
    });
    const metadataChanged = existingAsset && (
      existingAsset.bytes !== metadata.bytes
      || existingAsset.checksumSha256 !== metadata.checksumSha256
      || existingAsset.sampleRate !== metadata.sampleRate
      || existingAsset.frameCount !== metadata.frameCount
      || existingAsset.durationMs !== metadata.durationMs
    );
    if (metadataChanged && existingAsset.stems.some((linked) => linked.revision.publishedAt)) {
      return noStoreJson({
        error: { code: "IMMUTABLE_MEDIA", message: "A storage object used by a published revision cannot be replaced" },
      }, { status: 409 });
    }
    assets.push(await db.mediaAsset.upsert({
      where: { storageKey: stem.storageKey },
      create: {
        storageKey: stem.storageKey,
        storageKind: mediaStorageKind() === "blob" ? "BLOB" : "FILESYSTEM",
        bytes: metadata.bytes,
        checksumSha256: metadata.checksumSha256,
        sampleRate: metadata.sampleRate,
        frameCount: metadata.frameCount,
        durationMs: metadata.durationMs,
        waveformJson: JSON.stringify(metadata.waveformPeaks),
        quarantined: true,
      },
      update: {
        bytes: metadata.bytes,
        checksumSha256: metadata.checksumSha256,
        sampleRate: metadata.sampleRate,
        frameCount: metadata.frameCount,
        durationMs: metadata.durationMs,
        waveformJson: JSON.stringify(metadata.waveformPeaks),
      },
    }));
  }
  const arrangement = await db.arrangement.create({
    data: {
      publicKey: randomToken(18),
      songId: input.songId,
      difficulty: input.difficulty,
      revisions: {
        create: {
          revisionNumber: 1,
          durationMs: input.durationMs,
          sampleRate: inspected[0]?.sampleRate ?? 44_100,
          syncConfirmedAt: input.syncConfirmed ? new Date() : null,
          ...(input.stems.length ? {
            stems: { create: input.stems.map((stem, index) => ({
              slot: stem.slot,
              instrument: stem.instrument,
              label: stem.label,
              mediaAssetId: assets[index]!.id,
            })) },
          } : {}),
          ...(input.hints.length ? {
            hints: { create: input.hints.map((hint, index) => ({ ...hint, position: index + 1 })) },
          } : {}),
        },
      },
    },
    include: { revisions: { include: { stems: { include: { mediaAsset: true } }, hints: true } }, song: { include: { artist: true } } },
  });
  const detail = await db.arrangement.findUnique({
    where: { id: arrangement.id },
    include: {
      song: { include: { artist: true, rights: true, genres: { include: { genre: true } } } },
      revisions: { include: { stems: { include: { mediaAsset: true }, orderBy: { slot: "asc" } }, hints: { orderBy: { position: "asc" } }, validationReports: { orderBy: { checkedAt: "desc" } } }, orderBy: { revisionNumber: "desc" } },
    },
  });
  return noStoreJson(adminArrangementDetailDto(detail!), { status: 201 });
}
