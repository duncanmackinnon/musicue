import type { NextRequest } from "next/server";
import { partySessionSchema } from "@/lib/game/schemas";
import { createPartySession } from "@/lib/server/attempts";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { attemptErrorResponse, withAnonymousCookie } from "@/lib/server/route-utils";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { getOrCreateAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const parsed = partySessionSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const session = await getOrCreateAnonymousSession(request);
  try {
    return withAnonymousCookie(noStoreJson(await createPartySession(
      session.id,
      parsed.data.rounds,
      parsed.data.packSlug,
      playerAccessForRequest(request, true),
    )), session);
  } catch (error) {
    return withAnonymousCookie(attemptErrorResponse(error), session);
  }
}
