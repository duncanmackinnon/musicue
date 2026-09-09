import type { NextRequest } from "next/server";
import { inspectArtwork, storedObjectBytes } from "@/lib/server/artwork";
import { database } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { requireAnonymousSession } from "@/lib/server/session";
import { mediaStorage } from "@/lib/server/storage";
import { parseArtworkGrant } from "@/lib/server/tokens";
import {
  currentPlayerRevisionWhere,
  revisionPermitsPlayerAccess,
} from "@/lib/server/publication-access";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ grant: string }> }) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const { grant } = await params;
  const payload = parseArtworkGrant(grant);
  if (!payload || payload.sessionId !== session.id) return apiError(403, "FORBIDDEN", "Artwork grant is invalid or expired");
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
          packItems: { include: { pack: true } },
          arrangement: { include: { song: { include: { rights: true } } } },
        },
      },
    },
  });
  if (!attempt || attempt.version !== payload.version || !["SOLVED", "FAILED"].includes(attempt.status)) {
    return apiError(403, "FORBIDDEN", "Artwork grant is no longer authorized");
  }
  if (!revisionPermitsPlayerAccess(attempt.revision, access)) {
    return apiError(403, "FORBIDDEN", "Artwork grant is no longer authorized");
  }
  const key = attempt.revision.arrangement.song.artworkPath;
  if (!key || key.startsWith("/") || /^https?:\/\//u.test(key)) return apiError(404, "MEDIA_UNAVAILABLE", "Artwork is unavailable");
  const stored = await mediaStorage().get(key);
  if (!stored) return apiError(404, "MEDIA_UNAVAILABLE", "Artwork is unavailable");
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
