import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  get: vi.fn(),
  revisionWhere: { accessGate: "current-player-revision" },
  currentPlayerRevisionWhere: vi.fn(),
  revisionPermitsPlayerAccess: vi.fn(),
  playerAccessForRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/artwork", () => ({
  inspectArtwork: vi.fn(),
  storedObjectBytes: vi.fn(),
}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({ attempt: { findFirst: mocks.findFirst } }),
}));
vi.mock("@/lib/server/publication-access", () => ({
  currentPlayerRevisionWhere: mocks.currentPlayerRevisionWhere,
  revisionPermitsPlayerAccess: mocks.revisionPermitsPlayerAccess,
}));
vi.mock("@/lib/server/player-access", () => ({
  playerAccessForRequest: mocks.playerAccessForRequest,
}));
vi.mock("@/lib/server/session", () => ({
  requireAnonymousSession: async () => ({ id: "session-1", tokenHash: "session-hash" }),
}));
vi.mock("@/lib/server/storage", () => ({
  mediaStorage: () => ({ get: mocks.get }),
}));
vi.mock("@/lib/server/tokens", () => ({
  parseArtworkGrant: () => ({
    kind: "artwork",
    sessionId: "session-1",
    attemptId: "attempt-1",
    version: 4,
    exp: 2_000_000_000,
  }),
}));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentPlayerRevisionWhere.mockReturnValue(mocks.revisionWhere);
  mocks.revisionPermitsPlayerAccess.mockReturnValue(true);
  mocks.playerAccessForRequest.mockReturnValue({ operatorAuthenticated: false });
  mocks.findFirst.mockImplementation(async ({ where }: { where: { revision?: unknown } }) =>
    where.revision === mocks.revisionWhere
      ? null
      : {
          version: 4,
          status: "SOLVED",
          revision: {
            arrangement: {
              song: { artworkPath: "artwork/song-1/cover.png" },
            },
          },
        });
});

describe("GET /api/artwork/[grant]", () => {
  it("rejects an attempt whose revision is no longer player-accessible", async () => {
    const request = new Request("http://localhost/api/artwork/encrypted-grant") as NextRequest;

    const response = await GET(request, { params: Promise.resolve({ grant: "encrypted-grant" }) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Artwork grant is no longer authorized",
      },
    });
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "attempt-1",
        sessionId: "session-1",
        revision: mocks.revisionWhere,
      },
    }));
    expect(mocks.currentPlayerRevisionWhere).toHaveBeenCalledWith({
      operatorAuthenticated: false,
    });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("rechecks the complete revision-level guard for anonymous hosted artwork", async () => {
    const access = { operatorAuthenticated: false };
    const revision = {
      selectable: true,
      arrangement: {
        status: "PRIVATE",
        song: { artworkPath: "artwork/song-1/cover.png" },
      },
      stems: [],
      packItems: [],
    };
    mocks.playerAccessForRequest.mockReturnValue(access);
    mocks.findFirst.mockResolvedValue({
      version: 4,
      status: "SOLVED",
      revision,
    });
    mocks.revisionPermitsPlayerAccess.mockReturnValue(false);
    const request = new Request("http://localhost/api/artwork/encrypted-grant") as NextRequest;

    const response = await GET(request, { params: Promise.resolve({ grant: "encrypted-grant" }) });

    expect(response.status).toBe(403);
    expect(mocks.revisionPermitsPlayerAccess).toHaveBeenCalledWith(revision, access);
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
