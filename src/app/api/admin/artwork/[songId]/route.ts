import type { NextRequest } from "next/server";
import { inspectArtwork, storedObjectBytes } from "@/lib/server/artwork";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { mediaStorage } from "@/lib/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ songId: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const { songId } = await params;
  const db = await database();
  const song = await db.song.findUnique({ where: { id: songId }, select: { artworkPath: true } });
  if (!song?.artworkPath || song.artworkPath.startsWith("/") || /^https?:\/\//u.test(song.artworkPath)) {
    return apiError(404, "MEDIA_UNAVAILABLE", "Private artwork is unavailable");
  }
  const stored = await mediaStorage().get(song.artworkPath);
  if (!stored) return apiError(404, "MEDIA_UNAVAILABLE", "Private artwork is unavailable");
  const bytes = await storedObjectBytes(stored.body);
  let metadata;
  try {
    metadata = inspectArtwork(bytes);
  } catch {
    return apiError(422, "MEDIA_UNAVAILABLE", "Stored artwork is invalid");
  }
  return new Response(Uint8Array.from(bytes).buffer, {
    headers: {
      "Content-Type": metadata.contentType,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...(metadata.contentType === "image/svg+xml"
        ? { "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }
        : {}),
    },
  });
}
