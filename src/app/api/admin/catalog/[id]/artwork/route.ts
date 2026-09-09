import type { NextRequest } from "next/server";
import { z } from "zod";
import { productConfig } from "@/config/product";
import { inspectArtwork, storedObjectBytes } from "@/lib/server/artwork";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminSongDto } from "@/lib/server/admin-dto";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { mediaStorage } from "@/lib/server/storage";
import { parseAdminUploadGrant } from "@/lib/server/upload-grants";

export const runtime = "nodejs";
const schema = z.object({ uploadToken: z.string().min(1).max(4000) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const grant = parseAdminUploadGrant(parsed.data.uploadToken);
  if (!grant || grant.kind !== "admin-artwork-upload" || grant.songId !== id) {
    return noStoreJson({ error: { code: "FORBIDDEN", message: "Artwork upload binding is invalid or expired" } }, { status: 403 });
  }
  const stored = await mediaStorage().get(grant.key);
  if (!stored) return noStoreJson({ error: { code: "MEDIA_UNAVAILABLE", message: "Uploaded artwork could not be found" } }, { status: 404 });
  if (stored.size > productConfig.limits.maxArtworkBytes || stored.size > grant.maxBytes) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Uploaded artwork exceeds its authorized size" } }, { status: 422 });
  }
  try {
    const metadata = inspectArtwork(await storedObjectBytes(stored.body));
    if (metadata.contentType !== grant.contentType) {
      return noStoreJson({ error: { code: "BAD_REQUEST", message: "Artwork content does not match its declared type" } }, { status: 422 });
    }
  } catch (error) {
    return noStoreJson({ error: { code: "INVALID_ARTWORK", message: error instanceof Error ? error.message : "Invalid artwork" } }, { status: 422 });
  }
  const db = await database();
  const existing = await db.song.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return noStoreJson({ error: { code: "NOT_FOUND", message: "Song not found" } }, { status: 404 });
  const song = await db.song.update({
    where: { id },
    data: { artworkPath: grant.key },
    include: { artist: { include: { aliases: true } }, answerVariants: true, rights: true, arrangements: true },
  });
  return noStoreJson(adminSongDto(song));
}
