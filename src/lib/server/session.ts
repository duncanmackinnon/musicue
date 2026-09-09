import "server-only";

import type { NextRequest, NextResponse } from "next/server";
import { database } from "@/lib/server/db";
import { hashOpaqueToken, randomToken } from "@/lib/server/crypto";

export const ANONYMOUS_COOKIE = "musicue_session";

export type AnonymousSessionContext = {
  id: string;
  tokenHash: string;
  newCookieValue?: string;
};

export async function getOrCreateAnonymousSession(request: NextRequest): Promise<AnonymousSessionContext> {
  const db = await database();
  const existingToken = request.cookies.get(ANONYMOUS_COOKIE)?.value;

  if (existingToken) {
    const tokenHash = hashOpaqueToken(existingToken);
    const existing = await db.anonymousSession.findUnique({ where: { tokenHash } });
    if (existing) {
      await db.anonymousSession.update({ where: { id: existing.id }, data: { lastSeenAt: new Date() } });
      return { id: existing.id, tokenHash };
    }
  }

  const rawToken = randomToken();
  const tokenHash = hashOpaqueToken(rawToken);
  const created = await db.anonymousSession.create({ data: { tokenHash } });
  return { id: created.id, tokenHash, newCookieValue: rawToken };
}

export async function requireAnonymousSession(request: NextRequest): Promise<AnonymousSessionContext | null> {
  const rawToken = request.cookies.get(ANONYMOUS_COOKIE)?.value;
  if (!rawToken) return null;
  const tokenHash = hashOpaqueToken(rawToken);
  const db = await database();
  const existing = await db.anonymousSession.findUnique({ where: { tokenHash } });
  return existing ? { id: existing.id, tokenHash } : null;
}

export function applyAnonymousCookie(response: NextResponse, session: AnonymousSessionContext): void {
  if (!session.newCookieValue) return;
  response.cookies.set(ANONYMOUS_COOKIE, session.newCookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    priority: "high",
  });
}
