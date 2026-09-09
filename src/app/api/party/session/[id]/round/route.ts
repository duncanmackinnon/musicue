import type { NextRequest } from "next/server";
import { z } from "zod";
import { startPartyRound } from "@/lib/server/attempts";
import { apiError, noStoreJson, readJson, validationError } from "@/lib/server/http";
import { attemptErrorResponse } from "@/lib/server/route-utils";
import { playerAccessForRequest } from "@/lib/server/player-access";
import { requireAnonymousSession } from "@/lib/server/session";

export const runtime = "nodejs";
const bodySchema = z.object({
  roundIndex: z.number().int().min(0).max(9),
  replace: z.boolean().optional(),
  previousAttemptId: z.string().min(1).optional(),
}).refine((body) => !body.replace || Boolean(body.previousAttemptId), {
  message: "previousAttemptId is required when replacing a puzzle",
  path: ["previousAttemptId"],
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAnonymousSession(request);
  if (!session) return apiError(401, "UNAUTHORIZED", "Anonymous session is missing or expired");
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  try {
    const { id } = await params;
    return noStoreJson(await startPartyRound(
      session.id,
      id,
      parsed.data.roundIndex,
      parsed.data.replace ? { replace: true, previousAttemptId: parsed.data.previousAttemptId! } : undefined,
      playerAccessForRequest(request, true),
    ));
  } catch (error) {
    return attemptErrorResponse(error);
  }
}
