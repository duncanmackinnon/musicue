import "server-only";

import { decryptPayload, encryptPayload } from "@/lib/server/crypto";

const UPLOAD_GRANT_SECONDS = 15 * 60;

export type StemUploadPayload = {
  kind: "admin-stem-upload";
  arrangementId: string;
  key: string;
  maxBytes: number;
  exp: number;
};

export type ArtworkUploadPayload = {
  kind: "admin-artwork-upload";
  songId: string;
  key: string;
  maxBytes: number;
  contentType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  exp: number;
};

export type AdminUploadPayload = StemUploadPayload | ArtworkUploadPayload;

export function createAdminUploadGrant(
  payload: Omit<StemUploadPayload, "exp"> | Omit<ArtworkUploadPayload, "exp">,
): { token: string; expiresAt: string } {
  const expiresAt = new Date(Date.now() + UPLOAD_GRANT_SECONDS * 1000);
  return {
    token: encryptPayload({ ...payload, exp: Math.floor(expiresAt.getTime() / 1000) }),
    expiresAt: expiresAt.toISOString(),
  };
}

export function parseAdminUploadGrant(token: string): AdminUploadPayload | null {
  const payload = decryptPayload<AdminUploadPayload>(token);
  if (!payload || payload.exp <= Math.floor(Date.now() / 1000) || !payload.key || !Number.isInteger(payload.maxBytes)) return null;
  if (payload.kind === "admin-stem-upload") {
    return payload.arrangementId && payload.key.startsWith(`quarantine/${payload.arrangementId}/`) ? payload : null;
  }
  if (payload.kind === "admin-artwork-upload") {
    return payload.songId && payload.key.startsWith(`artwork/${payload.songId}/`) ? payload : null;
  }
  return null;
}
