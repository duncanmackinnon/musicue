import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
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

import { GET } from "@/app/api/catalog/search/route";

beforeEach(() => {
  mocks.findMany.mockReset();
  mocks.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("catalogue search access", () => {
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
});
