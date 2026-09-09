import type { NextResponse } from "next/server";
import { AttemptServiceError } from "@/lib/server/attempts";
import { apiError } from "@/lib/server/http";
import { applyAnonymousCookie, type AnonymousSessionContext } from "@/lib/server/session";

export function withAnonymousCookie(response: NextResponse, session: AnonymousSessionContext): NextResponse {
  applyAnonymousCookie(response, session);
  return response;
}

export function attemptErrorResponse(error: unknown): NextResponse {
  if (!(error instanceof AttemptServiceError)) {
    console.error("Unhandled attempt error", error);
    return apiError(500, "INTERNAL_ERROR", "The game service could not complete that request");
  }
  if (error.code === "NOT_FOUND") return apiError(404, "NOT_FOUND", error.message);
  if (error.code === "VERSION_CONFLICT") {
    return apiError(409, "VERSION_CONFLICT", error.message, { snapshot: error.snapshot });
  }
  if (error.code === "DUPLICATE_GUESS") {
    return apiError(409, "DUPLICATE_GUESS", error.message, { snapshot: error.snapshot });
  }
  if (error.code === "NO_HINT") return apiError(409, "NO_HINT", error.message, { snapshot: error.snapshot });
  if (error.code === "TERMINAL_ATTEMPT") {
    return apiError(409, "TERMINAL_ATTEMPT", error.message, { snapshot: error.snapshot });
  }
  return apiError(422, "BAD_REQUEST", error.message);
}
