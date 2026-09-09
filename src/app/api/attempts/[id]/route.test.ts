import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAnonymousSession: vi.fn(),
  consumeRateLimit: vi.fn(),
  loadOwnedAttempt: vi.fn(),
  toAttemptSnapshot: vi.fn(),
  attemptErrorResponse: vi.fn(),
  playerAccessForRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/session", () => ({
  requireAnonymousSession: mocks.requireAnonymousSession,
}));
vi.mock("@/lib/server/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
}));
vi.mock("@/lib/server/attempts", () => ({
  loadOwnedAttempt: mocks.loadOwnedAttempt,
  toAttemptSnapshot: mocks.toAttemptSnapshot,
}));
vi.mock("@/lib/server/route-utils", () => ({
  attemptErrorResponse: mocks.attemptErrorResponse,
}));
vi.mock("@/lib/server/player-access", () => ({
  playerAccessForRequest: mocks.playerAccessForRequest,
}));

import { GET } from "./route";

function request() {
  return new Request("http://localhost/api/attempts/attempt-1") as NextRequest;
}

const context = { params: Promise.resolve({ id: "attempt-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAnonymousSession.mockResolvedValue({ id: "session-1" });
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 3600 });
  mocks.loadOwnedAttempt.mockResolvedValue({ id: "attempt-1" });
  mocks.toAttemptSnapshot.mockResolvedValue({ id: "attempt-1", status: "ACTIVE" });
  mocks.attemptErrorResponse.mockReturnValue(Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }));
  mocks.playerAccessForRequest.mockReturnValue({ operatorAuthenticated: false });
});

describe("GET /api/attempts/[id]", () => {
  it("enforces the database-backed hourly session limit before restoration", async () => {
    mocks.consumeRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 721 });

    const response = await GET(request(), context);

    expect(mocks.consumeRateLimit).toHaveBeenCalledWith({
      principal: "session-1",
      action: "attempt-restore",
      limit: 120,
      windowSeconds: 3600,
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("721");
    expect(mocks.loadOwnedAttempt).not.toHaveBeenCalled();
    expect(mocks.toAttemptSnapshot).not.toHaveBeenCalled();
  });

  it("restores only after the session limit allows the request", async () => {
    const response = await GET(request(), context);

    const access = { operatorAuthenticated: false };
    expect(mocks.loadOwnedAttempt).toHaveBeenCalledWith("attempt-1", "session-1", access);
    expect(mocks.toAttemptSnapshot).toHaveBeenCalledWith({ id: "attempt-1" }, access);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ id: "attempt-1", status: "ACTIVE" });
  });

  it("does not spend a rate-limit unit without an anonymous session", async () => {
    mocks.requireAnonymousSession.mockResolvedValue(null);

    const response = await GET(request(), context);

    expect(response.status).toBe(401);
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.loadOwnedAttempt).not.toHaveBeenCalled();
  });

  it("preserves the existing owned-attempt error mapping", async () => {
    const error = new Error("not owned");
    mocks.loadOwnedAttempt.mockRejectedValue(error);

    const response = await GET(request(), context);

    expect(mocks.attemptErrorResponse).toHaveBeenCalledWith(error);
    expect(response.status).toBe(404);
  });
});
