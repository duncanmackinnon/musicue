import type { NextRequest } from "next/server";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { mediaStorage } from "@/lib/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ stemId: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const { stemId } = await params;
  const db = await database();
  const stem = await db.stem.findUnique({ where: { id: stemId }, include: { mediaAsset: true } });
  if (!stem) return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  const object = await mediaStorage().get(stem.mediaAsset.storageKey);
  if (!object) return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  return new Response(object.body as BodyInit, {
    headers: {
      "Content-Type": object.contentType,
      "Content-Length": String(object.size),
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "none",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
