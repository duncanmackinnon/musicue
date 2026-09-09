import type { NextRequest } from "next/server";
import { adminSessionInfo } from "@/lib/server/admin-auth";
import { apiError, noStoreJson } from "@/lib/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const session = adminSessionInfo(request);
  return session ? noStoreJson(session) : apiError(401, "UNAUTHORIZED", "Administrator session is missing or expired");
}
