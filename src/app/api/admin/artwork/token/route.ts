import type { NextRequest } from "next/server";
import { z } from "zod";
import { productConfig } from "@/config/product";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { randomToken } from "@/lib/server/crypto";
import { database } from "@/lib/server/db";
import { mediaStorageKind } from "@/lib/server/env";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { createAdminUploadGrant, type ArtworkUploadPayload } from "@/lib/server/upload-grants";

export const runtime = "nodejs";

const acceptedTypes = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;
const schema = z.object({
  songId: z.string().min(1),
  filename: z.string().trim().min(1).max(240),
  contentType: z.enum(acceptedTypes),
  size: z.number().int().positive().max(productConfig.limits.maxArtworkBytes),
});

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const db = await database();
  const song = await db.song.findUnique({ where: { id: parsed.data.songId }, select: { id: true } });
  if (!song) return noStoreJson({ error: { code: "NOT_FOUND", message: "Song not found" } }, { status: 404 });

  const extension = parsed.data.contentType === "image/jpeg"
    ? "jpg"
    : parsed.data.contentType.split("/")[1]?.replace("svg+xml", "svg") ?? "image";
  const key = `artwork/${song.id}/${randomToken(18)}.${extension}`;
  const grant = createAdminUploadGrant({
    kind: "admin-artwork-upload",
    songId: song.id,
    key,
    maxBytes: parsed.data.size,
    contentType: parsed.data.contentType as ArtworkUploadPayload["contentType"],
  });
  if (mediaStorageKind() === "blob") {
    return noStoreJson({
      provider: "blob",
      handleUploadUrl: "/api/admin/uploads",
      pathname: key,
      clientPayload: grant.token,
      uploadToken: grant.token,
      expiresAt: grant.expiresAt,
    });
  }
  return noStoreJson({
    provider: "filesystem",
    uploadUrl: `/api/admin/uploads/direct/${encodeURIComponent(grant.token)}`,
    pathname: key,
    token: grant.token,
    uploadToken: grant.token,
    expiresAt: grant.expiresAt,
  });
}
