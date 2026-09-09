import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { adminLoginSchema } from "@/lib/game/schemas";
import { issueAdminCookie, verifyAdminPassword } from "@/lib/server/admin-auth";
import { apiError, readJson, validationError } from "@/lib/server/http";
import { hasTrustedOrigin } from "@/lib/server/origin";
import { consumeRateLimit, requestIpPrincipal } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!hasTrustedOrigin(request)) return apiError(403, "FORBIDDEN", "Untrusted request origin");
  const limit = await consumeRateLimit({
    principal: requestIpPrincipal(request),
    action: "admin-login",
    limit: 5,
    windowSeconds: 15 * 60,
  });
  if (!limit.allowed) {
    const response = apiError(429, "RATE_LIMITED", "Too many login attempts");
    response.headers.set("Retry-After", String(limit.retryAfterSeconds));
    return response;
  }
  const parsed = adminLoginSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  if (!verifyAdminPassword(parsed.data.password)) {
    return apiError(401, "UNAUTHORIZED", "Invalid administrator password");
  }
  const response = NextResponse.json({ authenticated: true });
  response.headers.set("Cache-Control", "private, no-store");
  issueAdminCookie(response);
  return response;
}
