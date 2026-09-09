import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { database, disconnectDatabaseForTests } from "@/lib/server/db-core";

const integration = process.env.RUN_DB_INTEGRATION === "1" ? describe : describe.skip;

integration("database invariants", () => {
  const suffix = randomUUID().replaceAll("-", "");
  let sessionId = "";
  let artistId = "";
  let songId = "";
  let arrangementId = "";
  let revisionId = "";
  let attemptId = "";

  beforeAll(async () => {
    const db = await database();
    const session = await db.anonymousSession.create({ data: { tokenHash: `integration-session-${suffix}` } });
    const artist = await db.artist.create({ data: { name: "Integration Artist", normalizedName: `integration artist ${suffix}` } });
    const song = await db.song.create({
      data: {
        slug: `integration-song-${suffix}`,
        title: "Integration Song",
        normalizedTitle: `integration song ${suffix}`,
        artistId: artist.id,
      },
    });
    const arrangement = await db.arrangement.create({
      data: { publicKey: `integration-arrangement-${suffix}`, songId: song.id },
    });
    const revision = await db.arrangementRevision.create({
      data: { arrangementId: arrangement.id, revisionNumber: 1, durationMs: 24_000 },
    });
    const attempt = await db.attempt.create({
      data: { sessionId: session.id, revisionId: revision.id, mode: "PRACTICE" },
    });
    sessionId = session.id;
    artistId = artist.id;
    songId = song.id;
    arrangementId = arrangement.id;
    revisionId = revision.id;
    attemptId = attempt.id;
  });

  afterAll(async () => {
    const db = await database();
    await db.dailyPuzzle.deleteMany({ where: { revisionId } });
    await db.rateLimitBucket.deleteMany({ where: { action: { startsWith: `integration-${suffix}` } } });
    await db.anonymousSession.delete({ where: { id: sessionId } });
    await db.arrangement.delete({ where: { id: arrangementId } });
    await db.song.delete({ where: { id: songId } });
    await db.artist.delete({ where: { id: artistId } });
    await disconnectDatabaseForTests();
  });

  it("allows exactly one compare-and-swap transition under concurrency", async () => {
    const db = await database();
    const outcomes = await Promise.all([
      db.attempt.updateMany({ where: { id: attemptId, version: 0 }, data: { version: 1, revealedCount: 2 } }),
      db.attempt.updateMany({ where: { id: attemptId, version: 0 }, data: { version: 1, revealedCount: 2 } }),
    ]);
    expect(outcomes.map((result) => result.count).sort()).toEqual([0, 1]);
  });

  it("enforces idempotency and semantic-guess uniqueness", async () => {
    const db = await database();
    const requestId = `request-${suffix}`;
    const actions = await Promise.allSettled([
      db.attemptAction.create({ data: { attemptId, requestId, kind: "REVEAL", expectedVersion: 0, resultVersion: 1, responseJson: "{}" } }),
      db.attemptAction.create({ data: { attemptId, requestId, kind: "REVEAL", expectedVersion: 0, resultVersion: 1, responseJson: "{}" } }),
    ]);
    expect(actions.filter((result) => result.status === "fulfilled")).toHaveLength(1);

    const guesses = await Promise.allSettled([
      db.guess.create({ data: { attemptId, submittedText: "Same!", normalizedText: `same-${suffix}`, correct: false, layerNumber: 1 } }),
      db.guess.create({ data: { attemptId, submittedText: " same ", normalizedText: `same-${suffix}`, correct: false, layerNumber: 1 } }),
    ]);
    expect(guesses.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("atomically counts fixed-window rate-limit traffic", async () => {
    const db = await database();
    const windowStart = new Date("2026-08-05T00:00:00.000Z");
    const expiresAt = new Date("2026-08-05T00:01:00.000Z");
    const action = `integration-${suffix}-rate`;
    const keyHash = `integration-${suffix}`;
    await Promise.all(Array.from({ length: 12 }, () => db.rateLimitBucket.upsert({
      where: { keyHash_action_windowStart: { keyHash, action, windowStart } },
      create: { keyHash, action, windowStart, expiresAt, count: 1 },
      update: { count: { increment: 1 } },
    })));
    const bucket = await db.rateLimitBucket.findUniqueOrThrow({
      where: { keyHash_action_windowStart: { keyHash, action, windowStart } },
    });
    expect(bucket.count).toBe(12);
  });

  it("rejects concurrent daily schedule collisions", async () => {
    const db = await database();
    const dateKey = `2099-12-${suffix.charCodeAt(0) % 8 + 10}`;
    const baseNumber = 900_000 + (suffix.charCodeAt(1) % 90_000);
    const scheduled = await Promise.allSettled([
      db.dailyPuzzle.create({ data: { dateKey, puzzleNumber: baseNumber, revisionId } }),
      db.dailyPuzzle.create({ data: { dateKey, puzzleNumber: baseNumber + 1, revisionId } }),
    ]);
    expect(scheduled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });
});
