import "server-only";

import type { NextRequest } from "next/server";

import {
  authorizeAdminMutation,
  isAdminAuthenticated,
  isAdminRequest,
} from "@/lib/server/admin-auth";
import {
  PUBLIC_PLAYER_ACCESS,
  type PlayerAccessContext,
} from "@/lib/server/publication-access";

const OPERATOR_PLAYER_ACCESS: PlayerAccessContext = Object.freeze({
  operatorAuthenticated: true,
});

/** Resolve access only from the encrypted administrator cookie, never input. */
export function playerAccessForRequest(
  request: NextRequest,
  mutation = false,
): PlayerAccessContext {
  const authenticated = mutation
    ? authorizeAdminMutation(request)
    : isAdminRequest(request);
  return authenticated ? OPERATOR_PLAYER_ACCESS : PUBLIC_PLAYER_ACCESS;
}

/** Server Component counterpart to {@link playerAccessForRequest}. */
export async function playerAccessForServerComponent(): Promise<PlayerAccessContext> {
  return await isAdminAuthenticated()
    ? OPERATOR_PLAYER_ACCESS
    : PUBLIC_PLAYER_ACCESS;
}
