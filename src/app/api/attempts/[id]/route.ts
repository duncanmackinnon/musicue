import type { NextRequest } from "next/server";
import { loadOwnedAttempt, toAttemptSnapshot } from "@/lib/server/attempts";
import { apiError, noStoreJson } from "@/lib/server/http";
import { consumeRateLimit } from "@/lib/server/rate-limit";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { attemptErrorResponse } from "@/lib/server/route-utils";
import { requireAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const limit = await consumeRateLimit({
    principal: session.id,
    action: "attempt-restore",
    limit: 120,
    windowSeconds: 60 * 60,
  });
  if (!limit.allowed) {
    const response = apiError(429, "RATE_LIMITED", "Too many attempt restorations; try again shortly");
    response.headers.set("Retry-After", String(limit.retryAfterSeconds));
    return response;
  }
  try {
    const { id } = await params;
    const access = playerAccessForRequest(request);
    return noStoreJson(await toAttemptSnapshot(
      await loadOwnedAttempt(id, session.id, access),
      access,
    ));
  } catch (error) {
    return attemptErrorResponse(error);
  }
}
