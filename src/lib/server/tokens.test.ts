import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createArtworkGrant,
  createMediaGrant,
  mediaGrantAuthorization,
  parseArtworkGrant,
  parseMediaGrant,
} from "@/lib/server/tokens";

describe("media grants", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-05T12:00:00Z"));
    process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
  });

  it("rejects tampered and expired tokens", () => {
    const { token } = createMediaGrant({ sessionId: "s1", attemptId: "a1", slot: 1, version: 2 });
    expect(parseMediaGrant(token)).toMatchObject({ attemptId: "a1", slot: 1, version: 2 });
    const tampered = `${token.slice(0, -2)}zz`;
    expect(parseMediaGrant(tampered)).toBeNull();
    vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
    expect(parseMediaGrant(token)).toBeNull();
  });

  it("checks ownership, attempt version, and reveal entitlement", () => {
    const { token } = createMediaGrant({ sessionId: "owner", attemptId: "attempt", slot: 2, version: 4 });
    const payload = parseMediaGrant(token)!;
    const base = { id: "attempt", sessionId: "owner", version: 4, status: "ACTIVE", revealedCount: 1, slots: [1, 2, 3] };
    expect(mediaGrantAuthorization(payload, base)).toBe("UNREVEALED");
    expect(mediaGrantAuthorization(payload, { ...base, sessionId: "other" })).toBe("WRONG_SESSION");
    expect(mediaGrantAuthorization(payload, { ...base, version: 5 })).toBe("STALE_VERSION");
    expect(mediaGrantAuthorization(payload, { ...base, status: "SOLVED" })).toBe("AUTHORIZED");
    expect(mediaGrantAuthorization(payload, null)).toBe("MISSING");
  });

  it("binds encrypted artwork grants to a terminal attempt snapshot", () => {
    const grant = createArtworkGrant({ sessionId: "session-1", attemptId: "attempt-1", version: 4 });
    expect(grant.token).not.toContain("session-1");
    expect(parseArtworkGrant(grant.token)).toMatchObject({
      kind: "artwork",
      sessionId: "session-1",
      attemptId: "attempt-1",
      version: 4,
    });
  });
});
