import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  ADMIN_COOKIE,
  adminSessionInfo,
  authorizeAdminMutation,
  issueAdminCookie,
} from "@/lib/server/admin-auth";

function issuedAdminToken(): string {
  const response = NextResponse.json({ ok: true });
  issueAdminCookie(response);
  const token = response.cookies.get(ADMIN_COOKIE)?.value;
  if (!token) throw new Error("Admin cookie was not issued");
  return token;
}

function requestWithToken(token: string, origin = "https://musicue.example"): NextRequest {
  return new NextRequest("https://musicue.example/api/attempts/daily", {
    method: "POST",
    headers: {
      cookie: `${ADMIN_COOKIE}=${token}`,
      origin,
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-09T12:00:00.000Z"));
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SESSION_SECRET", "admin-auth-test-session-secret-at-least-32-characters");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("administrator request proof", () => {
  it("accepts the encrypted cookie and same-origin mutations", () => {
    const request = requestWithToken(issuedAdminToken());

    expect(adminSessionInfo(request)).toEqual({
      authenticated: true,
      expiresAt: "2026-09-10T00:00:00.000Z",
    });
    expect(authorizeAdminMutation(request)).toBe(true);
  });

  it("rejects tampering, hostile origins, and expiration", () => {
    const token = issuedAdminToken();
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;

    expect(adminSessionInfo(requestWithToken(tampered))).toBeNull();
    expect(authorizeAdminMutation(requestWithToken(token, "https://attacker.example"))).toBe(false);

    vi.advanceTimersByTime(12 * 60 * 60 * 1_000 + 1_000);
    expect(adminSessionInfo(requestWithToken(token))).toBeNull();
  });
});
