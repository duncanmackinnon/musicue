import type { NextRequest } from "next/server";
import { startDailyAttempt } from "@/lib/server/attempts";
import { noStoreJson } from "@/lib/server/http";
import { attemptErrorResponse, withAnonymousCookie } from "@/lib/server/route-utils";
import { getOrCreateAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const session = await getOrCreateAnonymousSession(request);
  try {
    return withAnonymousCookie(noStoreJson(await startDailyAttempt(session.id)), session);
  } catch (error) {
    return withAnonymousCookie(attemptErrorResponse(error), session);
  }
}
