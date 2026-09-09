import type { NextRequest } from "next/server";
import { guessMutationSchema } from "@/lib/game/schemas";
import { mutateAttempt } from "@/lib/server/attempts";
import { apiError, noStoreJson, readJson, validationError } from "@/lib/server/http";
import { consumeRateLimit } from "@/lib/server/rate-limit";
import { attemptErrorResponse } from "@/lib/server/route-utils";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { requireAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const limit = await consumeRateLimit({ principal: session.id, action: "guess", limit: 20, windowSeconds: 60 });
  if (!limit.allowed) {
    const response = apiError(429, "RATE_LIMITED", "Too many guesses; try again shortly");
    response.headers.set("Retry-After", String(limit.retryAfterSeconds));
    return response;
  }
  const parsed = guessMutationSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  try {
    const { id } = await params;
    return noStoreJson(await mutateAttempt({
      attemptId: id,
      sessionId: session.id,
      action: "GUESS",
      ...parsed.data,
    }, playerAccessForRequest(request, true)));
  } catch (error) {
    return attemptErrorResponse(error);
  }
}
