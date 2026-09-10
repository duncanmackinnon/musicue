import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  playerAccessForRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({ song: { findMany: mocks.findMany } }),
}));
vi.mock("@/lib/server/session", () => ({
  requireAnonymousSession: async () => ({ id: "private-session" }),
}));
vi.mock("@/lib/server/rate-limit", () => ({
  consumeRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
  requestIpPrincipal: () => "private-ip",
}));
vi.mock("@/lib/server/tokens", () => ({
  createCandidateToken: (songId: string) => `candidate-${songId}`,
}));
vi.mock("@/lib/server/player-access", () => ({
  playerAccessForRequest: mocks.playerAccessForRequest,
}));

import { GET } from "@/app/api/catalog/search/route";

beforeEach(() => {
  mocks.findMany.mockReset();
  mocks.findMany.mockResolvedValue([]);
  mocks.playerAccessForRequest.mockReset();
  mocks.playerAccessForRequest.mockReturnValue({ operatorAuthenticated: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("catalogue search access", () => {
  it("returns typo-tolerant candidates without exposing accepted aliases", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "seven-nation-army",
        title: "Seven Nation Army",
        normalizedTitle: "seven nation army",
        youtubeViewCount: 800_000_000,
        artist: {
          name: "The White Stripes",
          normalizedName: "the white stripes",
          aliases: [{ value: "White Stripes" }],
        },
        answerVariants: [{ value: "Seven Nation" }],
      },
    ]);
    const request = {
      nextUrl: new URL("https://musicue.example/api/catalog/search?q=white%20strpes"),
    } as NextRequest;

    const response = await GET(request);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual([{
      token: "candidate-seven-nation-army",
      title: "Seven Nation Army",
      artist: "The White Stripes",
      display: "Seven Nation Army — The White Stripes",
    }]);
    expect(payload[0]).not.toHaveProperty("titleAliases");
    expect(payload[0]).not.toHaveProperty("artistAliases");
    expect(payload[0]).not.toHaveProperty("answerVariants");
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ youtubeViewCount: "desc" }, { title: "asc" }],
      take: 1_000,
    }));
  });

  it("uses the private song branch only under the complete local gate", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "sqlite");
    vi.stubEnv("MEDIA_STORAGE", "filesystem");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");
    delete process.env.VERCEL;
    const request = {
      nextUrl: new URL("http://localhost:3000/api/catalog/search?q=signal"),
    } as NextRequest;

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          {
            AND: [
              {
                demo: false,
                rights: { is: { status: "INTERNAL_TESTING" } },
              },
              {
                arrangements: {
                  some: {
                    status: "PRIVATE",
                    revisions: {
                      some: {
                        selectable: true,
                        sourceFingerprint: { not: null },
                      },
                    },
                  },
                },
              },
            ],
          },
        ]),
      }),
    }));

    vi.stubEnv("VERCEL", "1");
    await GET(request);
    const disabledWhere = mocks.findMany.mock.calls[1]?.[0]?.where as { OR?: unknown[] };
    expect(disabledWhere.OR).toBeUndefined();
  });

  it("uses the hosted private branch only for the verified operator context", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    const request = {
      nextUrl: new URL("https://musicue.example/api/catalog/search?q=signal"),
    } as NextRequest;

    await GET(request);
    const publicWhere = mocks.findMany.mock.calls[0]?.[0]?.where as { OR?: unknown[] };
    expect(publicWhere.OR).toBeUndefined();

    mocks.playerAccessForRequest.mockReturnValue({ operatorAuthenticated: true });
    await GET(request);
    const operatorWhere = mocks.findMany.mock.calls[1]?.[0]?.where as { OR?: unknown[] };
    expect(operatorWhere.OR).toEqual(expect.arrayContaining([
      expect.objectContaining({
        AND: expect.arrayContaining([
          expect.objectContaining({ rights: { is: { status: "INTERNAL_TESTING" } } }),
        ]),
      }),
    ]));
  });

  it("uses the hosted private branch anonymously when public mode is explicitly enabled", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    const request = {
      nextUrl: new URL("https://musicue.example/api/catalog/search?q=signal"),
    } as NextRequest;

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(mocks.playerAccessForRequest).toHaveReturnedWith({
      operatorAuthenticated: false,
    });
    const where = mocks.findMany.mock.calls[0]?.[0]?.where as { OR?: unknown[] };
    expect(where.OR).toEqual(expect.arrayContaining([
      expect.objectContaining({
        AND: expect.arrayContaining([
          expect.objectContaining({ rights: { is: { status: "INTERNAL_TESTING" } } }),
        ]),
      }),
    ]));
  });
});
