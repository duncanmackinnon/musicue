import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clearAdminCookie } from "@/lib/server/admin-auth";
import { apiError } from "@/lib/server/http";
import { hasTrustedOrigin } from "@/lib/server/origin";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!hasTrustedOrigin(request)) return apiError(403, "FORBIDDEN", "Untrusted request origin");
  const response = NextResponse.json({ authenticated: false });
  response.headers.set("Cache-Control", "private, no-store");
  clearAdminCookie(response);
  return response;
}
