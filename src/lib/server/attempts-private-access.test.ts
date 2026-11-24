import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attemptFindFirst: vi.fn(),
  attemptFindMany: vi.fn(),
  attemptUpdate: vi.fn(),
  attemptUpdateMany: vi.fn(),
  dailyPuzzleFindMany: vi.fn(),
  revisionFindFirst: vi.fn(),
  revisionFindMany: vi.fn(),
  partyFindFirst: vi.fn(),
  partyUpdate: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({
    attempt: {
      findFirst: mocks.attemptFindFirst,
      findMany: mocks.attemptFindMany,
      update: mocks.attemptUpdate,
      updateMany: mocks.attemptUpdateMany,
    },
    arrangementRevision: {
      findFirst: mocks.revisionFindFirst,
      findMany: mocks.revisionFindMany,
    },
    partySession: {
      findFirst: mocks.partyFindFirst,
      update: mocks.partyUpdate,
    },
    dailyPuzzle: { findMany: mocks.dailyPuzzleFindMany },
  }),
}));

import {
  BULK_PRIVATE_LIBRARY_PACK,
  bulkPrivateLibraryDatabaseKeys,
} from "@/lib/catalog/private-library-seed";
import {
  loadOwnedAttempt,
  startPartyRound,
  toAttemptSnapshot,
  toPublicPuzzle,
  type AttemptRecord,
} from "@/lib/server/attempts";

const operatorAccess = { operatorAuthenticated: true } as const;
const managedKeys = bulkPrivateLibraryDatabaseKeys("abcdefghijk");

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
    wrongGuessCount: 0,
    hintCount: 0,
    createdAt: new Date("2026-09-09T12:00:00.000Z"),
    updatedAt: new Date("2026-09-09T12:00:00.000Z"),
    completedAt: null,
    revision: {
      selectable: true,
      publishedAt: null,
      sourceFingerprint: `musicue-production-draft-unreviewed-toolchain-v1:${"a".repeat(64)}:${"b".repeat(64)}`,
      durationMs: 24_000,
      hints: [{
        id: "hidden-hint-id-canary",
        position: 1,
        type: "CLUE",
        content: "HIDDEN_HINT_CONTENT_CANARY",
        penalty: 75,
      }],
      stems: [
        {
          slot: 1,
          instrument: "Drums",
          label: "Drums",
          mediaAsset: {
            storageKind: "BLOB",
            quarantined: false,
            storageKey: "private/FIRST_STEM_STORAGE_CANARY.wav",
            checksumSha256: "FIRST_STEM_CHECKSUM_CANARY",
          },
        },
        {
          slot: 2,
          instrument: "Bass",
          label: "Bass",
          mediaAsset: {
            storageKind: "BLOB",
            quarantined: false,
            storageKey: "private/SECOND_STEM_STORAGE_CANARY.wav",
            checksumSha256: "SECOND_STEM_CHECKSUM_CANARY",
          },
        },
      ],
      packItems: [{
        pack: { slug: BULK_PRIVATE_LIBRARY_PACK.slug, published: true },
      }],
      arrangement: {
        id: "ARRANGEMENT_ID_CANARY",
        status: "PRIVATE",
        publicKey: managedKeys.arrangementPublicKey,
        song: {
          id: "private-song",
          slug: managedKeys.songSlug,
          title: "Private Signal",
          album: null,
          releaseYear: 2024,
          youtubeViewCount: BigInt(10_000_000),
          youtubeViewsVerified: true,
          youtubeVideoId: "abcdefghijk",
          demo: false,
          artworkPath: "private/ARTWORK_STORAGE_CANARY.svg",
          externalUrl: null,
          artist: { name: "Private Artist", aliases: [] },
          answerVariants: [{
            id: "answer-variant-id-canary",
            songId: "private-song",
            value: "ANSWER_ALIAS_CANARY",
            normalizedValue: "answer alias canary",
            kind: "TITLE",
          }],
          genres: [{ genre: { label: "Rock" } }],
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
    await expect(toAttemptSnapshot(privateAttempt())).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Attempt not found",
    });
  });

  it("allows private grants on Vercel only for the authenticated operator context", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "hosted-test-session-secret-at-least-32-characters");
    vi.stubEnv("TOKEN_HASH_SECRET", "hosted-test-token-secret-at-least-32-characters");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");

    await expect(toAttemptSnapshot(privateAttempt())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(toAttemptSnapshot(privateAttempt(), operatorAccess)).resolves.toMatchObject({
      media: [expect.objectContaining({ slot: 1 })],
    });
  });

  it("allows anonymous hosted play without leaking the active answer or hidden stems", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "hosted-test-session-secret-at-least-32-characters");
    vi.stubEnv("TOKEN_HASH_SECRET", "hosted-test-token-secret-at-least-32-characters");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");

    const snapshot = await toAttemptSnapshot(privateAttempt());

    expect(snapshot.result).toBeUndefined();
    expect(snapshot.puzzle).toMatchObject({ releaseYear: 2024, youtubeViewCount: "10000000" });
    expect(snapshot.media).toHaveLength(1);
    expect(snapshot.media[0]?.slot).toBe(1);
    const serialized = JSON.stringify(snapshot);
    for (const canary of [
      "Private Signal",
      "Private Artist",
      "private-song",
      "abcdefghijk",
      "private-revision",
      "ARRANGEMENT_ID_CANARY",
      "ANSWER_ALIAS_CANARY",
      "HIDDEN_HINT_CONTENT_CANARY",
      "FIRST_STEM_STORAGE_CANARY",
      "FIRST_STEM_CHECKSUM_CANARY",
      "SECOND_STEM_STORAGE_CANARY",
      "SECOND_STEM_CHECKSUM_CANARY",
      "ARTWORK_STORAGE_CANARY",
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });

  it("exposes only the year and verified views in the daily puzzle clues", () => {
    const revision = privateAttempt().revision;
    const puzzle = {
      id: "daily-private",
      dateKey: "2026-09-24",
      puzzleNumber: 42,
      revisionId: "private-revision",
      published: true,
      createdAt: new Date("2026-09-24T00:00:00.000Z"),
      revision,
    } satisfies Parameters<typeof toPublicPuzzle>[0];

    const publicPuzzle = toPublicPuzzle(puzzle);
    expect(publicPuzzle).toMatchObject({ releaseYear: 2024, youtubeViewCount: "10000000" });
    const serialized = JSON.stringify(publicPuzzle);
    for (const hidden of ["Private Signal", "Private Artist", "abcdefghijk", "private-song", "ARTWORK_STORAGE_CANARY"]) {
      expect(serialized).not.toContain(hidden);
    }

    revision.arrangement.song.youtubeViewsVerified = false;
    expect(toPublicPuzzle(puzzle).youtubeViewCount).toBeNull();
    revision.arrangement.song.youtubeViewsVerified = true;
    revision.arrangement.song.demo = true;
    expect(toPublicPuzzle(puzzle).youtubeViewCount).toBeNull();
  });

  it("conceals an operator attempt after cookie expiry without mutating it", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "hosted-test-session-secret-at-least-32-characters");
    vi.stubEnv("TOKEN_HASH_SECRET", "hosted-test-token-secret-at-least-32-characters");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.attemptFindFirst.mockResolvedValue(privateAttempt());

    await expect(loadOwnedAttempt("private-attempt", "private-session"))
      .rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(mocks.revisionFindFirst).not.toHaveBeenCalled();
    expect(mocks.attemptUpdateMany).not.toHaveBeenCalled();

    mocks.revisionFindFirst.mockResolvedValue({ id: "private-revision" });
    await expect(loadOwnedAttempt(
      "private-attempt",
      "private-session",
      operatorAccess,
    )).resolves.toMatchObject({ id: "private-attempt", version: 0 });
    expect(mocks.attemptUpdateMany).not.toHaveBeenCalled();
  });

  it("never serializes terminal answer metadata without current private access", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "false");
    const terminal = privateAttempt();
    terminal.status = "SOLVED";
    terminal.version = 4;

    await expect(toAttemptSnapshot(terminal)).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Attempt not found",
    });
  });

  it("filters streak days through the same request-scoped revision access gate", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "hosted-test-session-secret-at-least-32-characters");
    vi.stubEnv("TOKEN_HASH_SECRET", "hosted-test-token-secret-at-least-32-characters");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    const terminal = privateAttempt();
    terminal.mode = "DAILY";
    terminal.status = "SOLVED";
    terminal.completedAt = new Date("2026-09-09T12:01:00.000Z");
    terminal.dailyPuzzleId = "daily-private";
    terminal.dailyPuzzle = {
      id: "daily-private",
      dateKey: "2026-09-09",
      puzzleNumber: 42,
      published: true,
    } as AttemptRecord["dailyPuzzle"];
    mocks.attemptFindMany.mockResolvedValue([]);
    mocks.dailyPuzzleFindMany.mockResolvedValue([]);

    await toAttemptSnapshot(terminal, operatorAccess);

    expect(mocks.dailyPuzzleFindMany).toHaveBeenCalledWith({
      where: {
        published: true,
        revision: {
          OR: expect.arrayContaining([expect.objectContaining({
            selectable: true,
            arrangement: expect.objectContaining({ status: "PRIVATE" }),
          })]),
        },
      },
      select: { dateKey: true },
      orderBy: { dateKey: "desc" },
    });
  });

  it("does not detach a private party attempt when the operator cookie has expired", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.partyFindFirst.mockResolvedValue({
      id: "party-internal",
      publicKey: "party-public",
      ownerSessionId: "private-session",
      rounds: 1,
      deckJson: JSON.stringify(["private-revision"]),
      eventLogJson: "[]",
    });
    mocks.attemptFindFirst.mockResolvedValue(privateAttempt());

    await expect(startPartyRound(
      "private-session",
      "party-public",
      0,
      { replace: true, previousAttemptId: "private-attempt" },
    )).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(mocks.revisionFindMany).not.toHaveBeenCalled();
    expect(mocks.attemptUpdate).not.toHaveBeenCalled();
    expect(mocks.partyUpdate).not.toHaveBeenCalled();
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
