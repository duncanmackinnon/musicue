import "server-only";

import type { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { decryptPayload, encryptPayload, verifyScryptPassword } from "@/lib/server/crypto";
import { hasTrustedOrigin } from "@/lib/server/origin";

export const ADMIN_COOKIE = "musicue_admin";
const ADMIN_TTL_SECONDS = 12 * 60 * 60;

type AdminCookiePayload = {
  role: "admin";
  exp: number;
};

export function verifyAdminPassword(password: string): boolean {
  const hash = process.env.ADMIN_PASSWORD_HASH;
  return Boolean(hash && verifyScryptPassword(password, hash));
}

export function issueAdminCookie(response: NextResponse): void {
  const value = encryptPayload({
    role: "admin",
    exp: Math.floor(Date.now() / 1000) + ADMIN_TTL_SECONDS,
  } satisfies AdminCookiePayload);
  response.cookies.set(ADMIN_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: ADMIN_TTL_SECONDS,
    priority: "high",
  });
}

export function clearAdminCookie(response: NextResponse): void {
  response.cookies.set(ADMIN_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export function isAdminRequest(request: NextRequest): boolean {
  return adminSessionInfo(request) !== null;
}

function decodeAdminSession(token: string | undefined): { authenticated: true; expiresAt: string } | null {
  if (!token) return null;
  const payload = decryptPayload<AdminCookiePayload>(token);
  if (payload?.role !== "admin" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return { authenticated: true, expiresAt: new Date(payload.exp * 1000).toISOString() };
}

export function adminSessionInfo(request: NextRequest): { authenticated: true; expiresAt: string } | null {
  return decodeAdminSession(request.cookies.get(ADMIN_COOKIE)?.value);
}

/** Server Component/layout helper; `cookies()` is async in Next.js 16. */
export async function readAdminSessionCookie(): Promise<{ authenticated: true; expiresAt: string } | null> {
  const store = await cookies();
  return decodeAdminSession(store.get(ADMIN_COOKIE)?.value);
}

export async function isAdminAuthenticated(): Promise<boolean> {
  return (await readAdminSessionCookie()) !== null;
}

export function authorizeAdminMutation(request: NextRequest): boolean {
  return hasTrustedOrigin(request) && isAdminRequest(request);
}
