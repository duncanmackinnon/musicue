import type { NextRequest } from "next/server";
import { practiceSelectionSchema } from "@/lib/game/schemas";
import { selectPracticeAttempt } from "@/lib/server/attempts";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { attemptErrorResponse, withAnonymousCookie } from "@/lib/server/route-utils";
import { getOrCreateAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const parsed = practiceSelectionSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const session = await getOrCreateAnonymousSession(request);
  try {
    return withAnonymousCookie(noStoreJson(await selectPracticeAttempt(
      session.id,
      parsed.data,
      playerAccessForRequest(request, true),
    )), session);
  } catch (error) {
    return withAnonymousCookie(attemptErrorResponse(error), session);
  }
}
