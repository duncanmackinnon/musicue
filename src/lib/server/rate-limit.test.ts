import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ upsert: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({ rateLimitBucket: { upsert: mocks.upsert } }),
}));

import { consumeRateLimit } from "@/lib/server/rate-limit";

describe("database rate buckets", () => {
  beforeEach(() => {
    mocks.upsert.mockReset();
    process.env.TOKEN_HASH_SECRET = "test-token-secret-that-is-long-enough";
  });

  it("uses fixed windows and blocks the first count over the limit", async () => {
    mocks.upsert.mockResolvedValueOnce({ count: 5 }).mockResolvedValueOnce({ count: 6 });
    const now = new Date("2026-08-05T12:07:30Z");
    await expect(consumeRateLimit({ principal: "ip", action: "login", limit: 5, windowSeconds: 900, now })).resolves.toMatchObject({ allowed: true, remaining: 0 });
    await expect(consumeRateLimit({ principal: "ip", action: "login", limit: 5, windowSeconds: 900, now })).resolves.toMatchObject({ allowed: false, remaining: 0, retryAfterSeconds: 450 });
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        keyHash: expect.stringMatching(/^[A-Za-z\d_-]{43}$/u),
        windowStart: new Date("2026-08-05T12:00:00Z"),
      }),
      update: expect.objectContaining({ count: { increment: 1 } }),
    }));
    expect(mocks.upsert.mock.calls[0]?.[0]?.create?.keyHash).not.toBe("ip");
  });
});
