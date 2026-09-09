import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAnonymousSession: vi.fn(),
  consumeRateLimit: vi.fn(),
  requestIpPrincipal: vi.fn(),
  parseMediaGrant: vi.fn(),
  mediaGrantAuthorization: vi.fn(),
  findFirst: vi.fn(),
  storageGet: vi.fn(),
  revisionPermitsPlayerAccess: vi.fn(),
  currentPlayerRevisionWhere: vi.fn(),
  playerAccessForRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/session", () => ({
  requireAnonymousSession: mocks.requireAnonymousSession,
}));
vi.mock("@/lib/server/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  requestIpPrincipal: mocks.requestIpPrincipal,
}));
vi.mock("@/lib/server/tokens", () => ({
  parseMediaGrant: mocks.parseMediaGrant,
  mediaGrantAuthorization: mocks.mediaGrantAuthorization,
}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({ attempt: { findFirst: mocks.findFirst } }),
}));
vi.mock("@/lib/server/storage", () => ({
  mediaStorage: () => ({ get: mocks.storageGet }),
}));
vi.mock("@/lib/server/publication-access", () => ({
  revisionPermitsPlayerAccess: mocks.revisionPermitsPlayerAccess,
  currentPlayerRevisionWhere: mocks.currentPlayerRevisionWhere,
}));
vi.mock("@/lib/server/player-access", () => ({
  playerAccessForRequest: mocks.playerAccessForRequest,
}));

import { GET } from "./route";

type MediaAssetOverrides = Partial<{
  quarantined: boolean;
  storageKind: string;
  contentType: string;
  bytes: number;
}>;

function attemptWithAsset(overrides: MediaAssetOverrides = {}) {
  return {
    id: "attempt-1",
    sessionId: "session-1",
    version: 3,
    status: "ACTIVE",
    revealedCount: 1,
    revision: {
      arrangement: { status: "PUBLISHED", song: { rights: { status: "ORIGINAL" } } },
      stems: [{
        slot: 1,
        mediaAsset: {
          storageKey: "catalogue/song/drums.wav",
          quarantined: false,
          storageKind: "FILESYSTEM",
          contentType: "audio/wav",
          bytes: 4,
          ...overrides,
        },
      }],
    },
  };
}

function request() {
  return new Request("http://localhost/api/media/grant-1") as NextRequest;
}

const context = { params: Promise.resolve({ grant: "grant-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MEDIA_STORAGE", "filesystem");
  mocks.requireAnonymousSession.mockResolvedValue({ id: "session-1" });
  mocks.consumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 3600 });
  mocks.requestIpPrincipal.mockReturnValue("ip:203.0.113.42");
  mocks.parseMediaGrant.mockReturnValue({
    kind: "media",
    sessionId: "session-1",
    attemptId: "attempt-1",
    slot: 1,
    version: 3,
    exp: 9_999_999_999,
  });
  mocks.mediaGrantAuthorization.mockReturnValue("AUTHORIZED");
  mocks.findFirst.mockResolvedValue(attemptWithAsset());
  mocks.storageGet.mockResolvedValue({
    body: new Uint8Array([1, 2, 3, 4]),
    contentType: "audio/wav",
    size: 4,
  });
  mocks.revisionPermitsPlayerAccess.mockReturnValue(true);
  mocks.currentPlayerRevisionWhere.mockReturnValue({});
  mocks.playerAccessForRequest.mockReturnValue({ operatorAuthenticated: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/media/[grant]", () => {
  it("enforces the database-backed hourly session limit before grant parsing", async () => {
    mocks.consumeRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 917 });

    const response = await GET(request(), context);

    expect(mocks.consumeRateLimit).toHaveBeenCalledWith({
      principal: "session-1",
      action: "media-stream",
      limit: 120,
      windowSeconds: 3600,
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("917");
    expect(mocks.parseMediaGrant).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it("enforces a separate IP-derived media limit before grant parsing", async () => {
    mocks.consumeRateLimit
      .mockResolvedValueOnce({ allowed: true, retryAfterSeconds: 3600 })
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 731 });

    const response = await GET(request(), context);

    expect(mocks.requestIpPrincipal).toHaveBeenCalledWith(expect.any(Request));
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith({
      principal: "ip:203.0.113.42",
      action: "media-stream-ip",
      limit: 360,
      windowSeconds: 3600,
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("731");
    expect(mocks.parseMediaGrant).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it.each([
    ["quarantined media", { quarantined: true }, "filesystem"],
    ["Blob metadata under filesystem configuration", { storageKind: "BLOB" }, "filesystem"],
    ["filesystem metadata under Blob configuration", { storageKind: "FILESYSTEM" }, "blob"],
  ])("rejects %s before private storage is read", async (_label, overrides, mediaStorage) => {
    vi.stubEnv("MEDIA_STORAGE", mediaStorage);
    mocks.findFirst.mockResolvedValue(attemptWithAsset(overrides));

    const response = await GET(request(), context);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: { code: "MEDIA_UNAVAILABLE", message: "Audio stem is unavailable" },
    });
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it("rejects a grant when its revision has been revoked from private play", async () => {
    const revisionAccess = {
      OR: [{ publishedAt: { not: null } }, {
        selectable: true,
        sourceFingerprint: { not: null },
        arrangement: { status: "PRIVATE" },
      }],
    };
    mocks.currentPlayerRevisionWhere.mockReturnValue(revisionAccess);
    mocks.findFirst.mockResolvedValue(null);

    const response = await GET(request(), context);

    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "attempt-1",
        sessionId: "session-1",
        revision: revisionAccess,
      },
    }));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Media grant is no longer authorized",
      },
    });
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it("threads the verified operator context through both private access checks", async () => {
    const access = { operatorAuthenticated: true };
    mocks.playerAccessForRequest.mockReturnValue(access);

    const response = await GET(request(), context);

    expect(response.status).toBe(200);
    expect(mocks.currentPlayerRevisionWhere).toHaveBeenCalledWith(access);
    expect(mocks.revisionPermitsPlayerAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangement: expect.objectContaining({ status: "PUBLISHED" }),
      }),
      access,
    );
  });

  it("authorizes anonymous hosted media with the complete revision-level guard", async () => {
    const access = { operatorAuthenticated: false };
    mocks.playerAccessForRequest.mockReturnValue(access);

    const response = await GET(request(), context);

    expect(response.status).toBe(200);
    expect(mocks.currentPlayerRevisionWhere).toHaveBeenCalledWith(access);
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      include: {
        revision: {
          include: expect.objectContaining({
            stems: { include: { mediaAsset: true } },
            packItems: { include: { pack: true } },
          }),
        },
      },
    }));
    expect(mocks.revisionPermitsPlayerAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        arrangement: expect.objectContaining({ status: "PUBLISHED" }),
        stems: expect.any(Array),
      }),
      access,
    );
  });

  it.each([
    ["size", { size: 5, contentType: "audio/wav" }],
    ["content type", { size: 4, contentType: "application/octet-stream" }],
  ])("rejects a storage-result %s mismatch", async (_label, stored) => {
    mocks.storageGet.mockResolvedValue({ body: new Uint8Array([1, 2, 3, 4]), ...stored });

    const response = await GET(request(), context);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: { code: "MEDIA_UNAVAILABLE", message: "Audio stem is unavailable" },
    });
  });

  it("streams with the recorded media headers after every integrity check passes", async () => {
    mocks.findFirst.mockResolvedValue(attemptWithAsset({ contentType: "audio/x-wav" }));
    mocks.storageGet.mockResolvedValue({
      body: new Uint8Array([1, 2, 3, 4]),
      contentType: "audio/x-wav",
      size: 4,
    });

    const response = await GET(request(), context);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("audio/x-wav");
    expect(response.headers.get("Content-Length")).toBe("4");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
