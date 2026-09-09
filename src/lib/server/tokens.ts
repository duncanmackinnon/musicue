import "server-only";

import { productConfig } from "@/config/product";
import { decryptPayload, encryptPayload } from "@/lib/server/crypto";

export type MediaGrantPayload = {
  kind: "media";
  sessionId: string;
  attemptId: string;
  slot: number;
  version: number;
  exp: number;
};

export type ArtworkGrantPayload = {
  kind: "artwork";
  sessionId: string;
  attemptId: string;
  version: number;
  exp: number;
};

type CandidatePayload = {
  kind: "candidate";
  songId: string;
  exp: number;
};

export function createMediaGrant(input: Omit<MediaGrantPayload, "kind" | "exp">): { token: string; expiresAt: string } {
  const expiresAt = new Date(Date.now() + productConfig.limits.mediaGrantSeconds * 1000);
  return {
    token: encryptPayload({ ...input, kind: "media", exp: Math.floor(expiresAt.getTime() / 1000) } satisfies MediaGrantPayload),
    expiresAt: expiresAt.toISOString(),
  };
}

export function parseMediaGrant(token: string): MediaGrantPayload | null {
  const payload = decryptPayload<MediaGrantPayload>(token);
  if (!payload || payload.kind !== "media" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  if (!Number.isInteger(payload.slot) || !Number.isInteger(payload.version)) return null;
  return payload;
}

export function createArtworkGrant(input: Omit<ArtworkGrantPayload, "kind" | "exp">): { token: string; expiresAt: string } {
  const expiresAt = new Date(Date.now() + productConfig.limits.mediaGrantSeconds * 1000);
  return {
    token: encryptPayload({ ...input, kind: "artwork", exp: Math.floor(expiresAt.getTime() / 1000) } satisfies ArtworkGrantPayload),
    expiresAt: expiresAt.toISOString(),
  };
}

export function parseArtworkGrant(token: string): ArtworkGrantPayload | null {
  const payload = decryptPayload<ArtworkGrantPayload>(token);
  if (!payload || payload.kind !== "artwork" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  if (!payload.sessionId || !payload.attemptId || !Number.isInteger(payload.version)) return null;
  return payload;
}

export type MediaGrantAttemptView = {
  id: string;
  sessionId: string;
  version: number;
  status: string;
  revealedCount: number;
  slots: readonly number[];
};

export function mediaGrantAuthorization(
  payload: MediaGrantPayload,
  attempt: MediaGrantAttemptView | null,
): "AUTHORIZED" | "WRONG_SESSION" | "STALE_VERSION" | "UNREVEALED" | "MISSING" {
  if (!attempt || payload.attemptId !== attempt.id || !attempt.slots.includes(payload.slot)) return "MISSING";
  if (payload.sessionId !== attempt.sessionId) return "WRONG_SESSION";
  if (payload.version !== attempt.version) return "STALE_VERSION";
  const terminal = attempt.status === "SOLVED" || attempt.status === "FAILED";
  if (!terminal && payload.slot > attempt.revealedCount) return "UNREVEALED";
  return "AUTHORIZED";
}

export function createCandidateToken(songId: string): string {
  return encryptPayload({
    kind: "candidate",
    songId,
    exp: Math.floor(Date.now() / 1000) + 5 * 60,
  } satisfies CandidatePayload);
}

export function parseCandidateToken(token: string): CandidatePayload | null {
  const payload = decryptPayload<CandidatePayload>(token);
  if (!payload || payload.kind !== "candidate" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}
