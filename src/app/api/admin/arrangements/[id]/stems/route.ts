import type { NextRequest } from "next/server";
import path from "node:path";
import { z } from "zod";
import { productConfig } from "@/config/product";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, loadAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { mediaStorageKind } from "@/lib/server/env";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { mediaStorage } from "@/lib/server/storage";
import { inspectPcmWav } from "@/lib/server/wav";

export const runtime = "nodejs";
const schema = z.object({
  filename: z.string().trim().min(1).max(240),
  bytes: z.number().int().positive().max(productConfig.limits.maxStemBytes),
  storageKey: z.string().trim().min(1).max(500),
  instrument: z.string().trim().max(100).optional(),
  label: z.string().trim().max(100).optional(),
  quarantineUrl: z.string().optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  if (!parsed.data.storageKey.startsWith(`quarantine/${id}/`)) {
    return noStoreJson({ error: { code: "FORBIDDEN", message: "Upload is not bound to this arrangement" } }, { status: 403 });
  }
  const arrangement = await loadAdminArrangement(id);
  const revision = arrangement?.revisions[0];
  if (!revision) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
  if (revision.publishedAt) return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot accept new stems" } }, { status: 409 });
  if (revision.stems.length >= productConfig.limits.maxStems) {
    return noStoreJson({ error: { code: "STEM_LIMIT", message: "This arrangement already has the maximum number of stems" } }, { status: 409 });
  }
  const stored = await mediaStorage().get(parsed.data.storageKey);
  if (!stored) return noStoreJson({ error: { code: "MEDIA_UNAVAILABLE", message: "Uploaded WAV could not be found" } }, { status: 404 });
  const bytes = stored.body instanceof Uint8Array
    ? stored.body
    : new Uint8Array(await new Response(stored.body).arrayBuffer());
  let metadata;
  try {
    metadata = inspectPcmWav(bytes);
  } catch (error) {
    return noStoreJson({ error: { code: "INVALID_WAV", message: error instanceof Error ? error.message : "Invalid WAV" } }, { status: 422 });
  }
  if (metadata.sampleRate !== 44_100) {
    return noStoreJson({ error: { code: "SAMPLE_RATE", message: "WAV stems must use a 44.1 kHz sample rate" } }, { status: 422 });
  }
  const db = await database();
  const asset = await db.mediaAsset.create({
    data: {
      storageKey: parsed.data.storageKey,
      storageKind: mediaStorageKind() === "blob" ? "BLOB" : "FILESYSTEM",
      bytes: metadata.bytes,
      checksumSha256: metadata.checksumSha256,
      sampleRate: metadata.sampleRate,
      frameCount: metadata.frameCount,
      durationMs: metadata.durationMs,
      waveformJson: JSON.stringify(metadata.waveformPeaks),
      quarantined: true,
    },
  });
  const fallback = path.basename(parsed.data.filename, path.extname(parsed.data.filename)).replaceAll(/[-_]+/gu, " ");
  await db.stem.create({
    data: {
      revisionId: revision.id,
      mediaAssetId: asset.id,
      slot: revision.stems.length + 1,
      instrument: parsed.data.instrument || fallback,
      label: parsed.data.label || fallback,
    },
  });
  return noStoreJson(await adminArrangementDtoById(id), { status: 201 });
}
