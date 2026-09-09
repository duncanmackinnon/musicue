import type { NextRequest } from "next/server";
import { z } from "zod";
import { productConfig } from "@/config/product";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { loadAdminArrangement } from "@/lib/server/admin-arrangements";
import { randomToken } from "@/lib/server/crypto";
import { mediaStorageKind } from "@/lib/server/env";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { createAdminUploadGrant } from "@/lib/server/upload-grants";

export const runtime = "nodejs";
const schema = z.object({
  arrangementId: z.string().min(1),
  filename: z.string().trim().min(1).max(240),
  contentType: z.string().max(100).optional(),
  size: z.number().int().positive().max(productConfig.limits.maxStemBytes),
});

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  if (!parsed.data.filename.toLocaleLowerCase().endsWith(".wav")) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Only WAV uploads are accepted" } }, { status: 422 });
  }
  const arrangement = await loadAdminArrangement(parsed.data.arrangementId);
  if (!arrangement) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
  if (arrangement.revisions[0]?.publishedAt) {
    return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot accept new stems" } }, { status: 409 });
  }
  const safeName = parsed.data.filename.replaceAll(/[^a-zA-Z0-9._-]/gu, "-");
  const key = `quarantine/${arrangement.id}/${randomToken(12)}-${safeName}`;
  const grant = createAdminUploadGrant({
    kind: "admin-stem-upload",
    arrangementId: arrangement.id,
    key,
    maxBytes: parsed.data.size,
  });
  if (mediaStorageKind() === "blob") {
    return noStoreJson({
      provider: "blob",
      handleUploadUrl: "/api/admin/uploads",
      pathname: key,
      key,
      clientPayload: grant.token,
      expiresAt: grant.expiresAt,
    });
  }
  return noStoreJson({
    provider: "filesystem",
    uploadUrl: `/api/admin/uploads/direct/${encodeURIComponent(grant.token)}`,
    token: grant.token,
    key,
    pathname: key,
    expiresAt: grant.expiresAt,
  });
}
