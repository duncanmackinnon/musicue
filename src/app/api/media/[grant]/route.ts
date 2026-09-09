import type { NextRequest } from "next/server";
import { database } from "@/lib/server/db";
import { mediaStorageKind } from "@/lib/server/env";
import { apiError } from "@/lib/server/http";
import { consumeRateLimit } from "@/lib/server/rate-limit";
import { requireAnonymousSession } from "@/lib/server/session";
import { mediaStorage } from "@/lib/server/storage";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { mediaGrantAuthorization, parseMediaGrant } from "@/lib/server/tokens";
import {
  arrangementRightsPermitPlayerAccess,
  currentPlayerRevisionWhere,
} from "@/lib/server/publication-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ grant: string }> }) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const limit = await consumeRateLimit({
    principal: session.id,
    action: "media-stream",
    limit: 120,
    windowSeconds: 60 * 60,
  });
  if (!limit.allowed) {
    const response = apiError(429, "RATE_LIMITED", "Too many media requests; try again shortly");
    response.headers.set("Retry-After", String(limit.retryAfterSeconds));
    return response;
  }
  const { grant } = await params;
  const payload = parseMediaGrant(grant);
  if (!payload || payload.sessionId !== session.id) {
    return apiError(403, "FORBIDDEN", "Media grant is invalid or expired");
  }
  const db = await database();
  const access = playerAccessForRequest(request);
  const attempt = await db.attempt.findFirst({
    where: {
      id: payload.attemptId,
      sessionId: session.id,
      revision: currentPlayerRevisionWhere(access),
    },
    include: {
      revision: {
        include: {
          stems: { include: { mediaAsset: true } },
          arrangement: { include: { song: { include: { rights: true } } } },
        },
      },
    },
  });
  if (!attempt) return apiError(403, "FORBIDDEN", "Media grant is no longer authorized");
  if (!arrangementRightsPermitPlayerAccess(attempt.revision.arrangement, access)) {
    return apiError(403, "FORBIDDEN", "Media rights are no longer active");
  }
  const authorization = mediaGrantAuthorization(payload, attempt ? {
    id: attempt.id,
    sessionId: attempt.sessionId,
    version: attempt.version,
    status: attempt.status,
    revealedCount: attempt.revealedCount,
    slots: attempt.revision.stems.map((stem) => stem.slot),
  } : null);
  if (authorization !== "AUTHORIZED") {
    return apiError(403, "FORBIDDEN", "Media grant is no longer authorized");
  }
  const stem = attempt.revision.stems.find((candidate) => candidate.slot === payload.slot);
  if (!stem) return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  const asset = stem.mediaAsset;
  const configuredStorageKind = mediaStorageKind() === "blob" ? "BLOB" : "FILESYSTEM";
  if (asset.quarantined || asset.storageKind !== configuredStorageKind) {
    return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  }
  const object = await mediaStorage().get(asset.storageKey);
  if (!object) return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  if (object.size !== asset.bytes || object.contentType !== asset.contentType) {
    return apiError(404, "MEDIA_UNAVAILABLE", "Audio stem is unavailable");
  }
  return new Response(object.body as BodyInit, {
    headers: {
      "Content-Type": asset.contentType,
      "Content-Length": String(asset.bytes),
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "none",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
