import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attemptFindFirst: vi.fn(),
  attemptUpdateMany: vi.fn(),
  revisionFindFirst: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({
    attempt: {
      findFirst: mocks.attemptFindFirst,
      updateMany: mocks.attemptUpdateMany,
    },
    arrangementRevision: { findFirst: mocks.revisionFindFirst },
  }),
}));

import {
  loadOwnedAttempt,
  toAttemptSnapshot,
  type AttemptRecord,
} from "@/lib/server/attempts";

function privateAttempt(): AttemptRecord {
  return {
    id: "private-attempt",
    sessionId: "private-session",
    revisionId: "private-revision",
    dailyPuzzleId: null,
    dailyPuzzle: null,
    mode: "PRACTICE",
    status: "ACTIVE",
    version: 0,
    revealedCount: 1,
    score: 1000,
    baseScoreSnapshot: 1000,
    extraStemPenaltySnapshot: 125,
    wrongGuessPenaltySnapshot: 50,
    defaultHintPenaltySnapshot: 75,
    minimumSolvedScoreSnapshot: 100,
    guesses: [],
    hintUses: [],
    revision: {
      durationMs: 24_000,
      hints: [],
      stems: [
        {
          slot: 1,
          instrument: "Drums",
          label: "Drums",
        },
      ],
      arrangement: {
        status: "PRIVATE",
        song: {
          demo: false,
          rights: { status: "INTERNAL_TESTING" },
        },
      },
    },
  } as unknown as AttemptRecord;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("private attempt media grants", () => {
  it("issues revealed media only while the complete local gate remains active", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "sqlite");
    vi.stubEnv("MEDIA_STORAGE", "filesystem");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");
    delete process.env.VERCEL;

    const enabled = await toAttemptSnapshot(privateAttempt());
    expect(enabled.media).toHaveLength(1);
    expect(enabled.media[0]).toEqual(expect.objectContaining({
      slot: 1,
      url: expect.stringMatching(/^\/api\/media\//u),
    }));

    vi.stubEnv("MEDIA_STORAGE", "blob");
    const disabled = await toAttemptSnapshot(privateAttempt());
    expect(disabled.media).toEqual([]);
  });

  it("fails an active attempt without exposing it after its private revision is revoked", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "sqlite");
    vi.stubEnv("MEDIA_STORAGE", "filesystem");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");
    delete process.env.VERCEL;
    mocks.attemptFindFirst.mockResolvedValue(privateAttempt());
    mocks.revisionFindFirst.mockResolvedValue(null);
    mocks.attemptUpdateMany.mockResolvedValue({ count: 1 });

    await expect(loadOwnedAttempt("private-attempt", "private-session"))
      .rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Attempt not found",
      });

    expect(mocks.revisionFindFirst).toHaveBeenCalledWith({
      where: {
        id: "private-revision",
        AND: [{
          OR: expect.arrayContaining([{
            selectable: true,
            sourceFingerprint: { not: null },
            arrangement: {
              status: "PRIVATE",
              song: {
                demo: false,
                rights: { is: { status: "INTERNAL_TESTING" } },
              },
            },
          }]),
        }],
      },
      select: { id: true },
    });
    expect(mocks.attemptUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "private-attempt",
        status: "ACTIVE",
        version: 0,
      }),
      data: expect.objectContaining({ status: "FAILED", score: 0 }),
    }));
  });
});
