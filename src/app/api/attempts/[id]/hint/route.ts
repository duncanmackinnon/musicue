import type { NextRequest } from "next/server";
import { attemptMutationSchema } from "@/lib/game/schemas";
import { mutateAttempt } from "@/lib/server/attempts";
import { apiError, noStoreJson, readJson, validationError } from "@/lib/server/http";
import { attemptErrorResponse } from "@/lib/server/route-utils";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { requireAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const parsed = attemptMutationSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  try {
    const { id } = await params;
    return noStoreJson(await mutateAttempt(
      { attemptId: id, sessionId: session.id, action: "HINT", ...parsed.data },
      playerAccessForRequest(request, true),
    ));
  } catch (error) {
    return attemptErrorResponse(error);
  }
}
