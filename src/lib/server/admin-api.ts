import "server-only";

import type { NextRequest } from "next/server";
import { apiError } from "@/lib/server/http";
import { authorizeAdminMutation, isAdminRequest } from "@/lib/server/admin-auth";

export function rejectUnauthenticatedAdmin(request: NextRequest, mutation = false) {
  if (mutation && !authorizeAdminMutation(request)) {
    return apiError(403, "FORBIDDEN", "Administrator authentication and a same-origin request are required");
  }
  if (!mutation && !isAdminRequest(request)) {
    return apiError(401, "UNAUTHORIZED", "Administrator session is missing or expired");
  }
  return null;
}
