import "server-only";

import { createHash } from "node:crypto";
import { productConfig } from "@/config/product";
import { acceptedAnswerKeys, normalizeCatalogueText } from "@/lib/catalog/normalize";
import { buildTerminalAnswerDetails } from "@/lib/catalog/terminal-answer";
import { serializeVerifiedYouTubeViewCount } from "@/lib/catalog/youtube-provenance";
import { transitionAttempt, type AttemptDomainAction } from "@/lib/game/state-machine";
import { isSemanticDuplicate, mutationPrecondition } from "@/lib/game/mutation-guards";
import { currentPuzzleDay } from "@/lib/game/time";
import { database } from "@/lib/server/db";
import type { Prisma } from "@/lib/server/generated/sqlite/client";
import { hashOpaqueToken } from "@/lib/server/crypto";
import {
  currentPlayerRevisionWhere,
  currentPlayerSongWhere,
  PUBLIC_PLAYER_ACCESS,
  revisionPermitsPlayerAccess,
  type PlayerAccessContext,
} from "@/lib/server/publication-access";
import { createArtworkGrant, createMediaGrant, parseCandidateToken } from "@/lib/server/tokens";
import type {
  AttemptMode,
  AttemptSnapshot,
  AttemptStatus,
  PublicPuzzle,
  ScoringRules,
  TerminalResult,
} from "@/types/game";

export const attemptInclude = {
  dailyPuzzle: true,
  guesses: { orderBy: { createdAt: "asc" } },
  hintUses: { orderBy: { position: "asc" } },
  revision: {
    include: {
      arrangement: {
        include: {
          song: {
            include: {
              artist: { include: { aliases: true } },
              answerVariants: true,
              genres: { include: { genre: true } },
              rights: true,
            },
          },
        },
      },
      stems: { orderBy: { slot: "asc" }, include: { mediaAsset: true } },
      hints: { orderBy: { position: "asc" } },
      packItems: { include: { pack: true } },
    },
  },
} satisfies Prisma.AttemptInclude;

export type AttemptRecord = Prisma.AttemptGetPayload<{ include: typeof attemptInclude }>;

const dailyPuzzleInclude = {
  revision: {
    include: {
      arrangement: { include: { song: true } },
      stems: { orderBy: { slot: "asc" } },
    },
  },
} satisfies Prisma.DailyPuzzleInclude;

type DailyPuzzleRecord = Prisma.DailyPuzzleGetPayload<{ include: typeof dailyPuzzleInclude }>;

export class AttemptServiceError extends Error {
  constructor(
    public readonly code:
      | "NOT_FOUND"
      | "VERSION_CONFLICT"
      | "DUPLICATE_GUESS"
      | "NO_HINT"
      | "TERMINAL_ATTEMPT"
      | "BAD_REQUEST",
    message: string,
    public readonly snapshot?: AttemptSnapshot,
  ) {
    super(message);
  }
}

function mode(value: string): AttemptMode {
  if (value === "DAILY" || value === "PRACTICE" || value === "PARTY") return value;
  throw new Error(`Invalid attempt mode: ${value}`);
}

function status(value: string): AttemptStatus {
  if (value === "ACTIVE" || value === "SOLVED" || value === "FAILED") return value;
  throw new Error(`Invalid attempt status: ${value}`);
}

function rulesFromRevision(revision: DailyPuzzleRecord["revision"]): ScoringRules {
  return {
    base: revision.baseScore,
    extraStemPenalty: revision.extraStemPenalty,
    wrongGuessPenalty: revision.wrongGuessPenalty,
    defaultHintPenalty: revision.defaultHintPenalty,
    minimumSolvedScore: revision.minimumSolvedScore,
  };
}

function rulesFromAttempt(attempt: AttemptRecord): ScoringRules {
  return {
    base: attempt.baseScoreSnapshot,
    extraStemPenalty: attempt.extraStemPenaltySnapshot,
    wrongGuessPenalty: attempt.wrongGuessPenaltySnapshot,
    defaultHintPenalty: attempt.defaultHintPenaltySnapshot,
    minimumSolvedScore: attempt.minimumSolvedScoreSnapshot,
  };
}

function dateContext(): { dateKey: string; nextRolloverAt: string } {
  return currentPuzzleDay(process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone);
}

export function toPublicPuzzle(puzzle: DailyPuzzleRecord): PublicPuzzle {
  const day = dateContext();
  return {
    puzzleKey: hashOpaqueToken(`daily-puzzle:${puzzle.id}`).slice(0, 24),
    puzzleNumber: puzzle.puzzleNumber,
    dateKey: puzzle.dateKey,
    nextRolloverAt: day.nextRolloverAt,
    durationSeconds: puzzle.revision.durationMs / 1000,
    releaseYear: puzzle.revision.arrangement.song.releaseYear,
    youtubeViewCount: serializeVerifiedYouTubeViewCount(puzzle.revision.arrangement.song),
    slots: puzzle.revision.stems.map((stem) => ({
      slot: stem.slot,
      instrument: stem.instrument,
      label: stem.label,
    })),
    scoring: rulesFromRevision(puzzle.revision),
  };
}

export async function getTodayPuzzle(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<DailyPuzzleRecord | null> {
  const db = await database();
  const { dateKey } = dateContext();
  const existingPublished = await db.dailyPuzzle.findFirst({
    where: {
      dateKey,
      published: true,
      revision: currentPlayerRevisionWhere(access),
    },
    include: dailyPuzzleInclude,
  });
  if (existingPublished) return existingPublished;

  const eligibleRevisions = await db.arrangementRevision.findMany({
    where: { AND: [currentPlayerRevisionWhere(PUBLIC_PLAYER_ACCESS), { selectable: true }] },
    select: { id: true, arrangement: { select: { songId: true } } },
    orderBy: [{ revisionNumber: "desc" }, { id: "asc" }],
  });
  if (eligibleRevisions.length === 0) return null;
  // Replacing an arrangement must not give the same song extra daily entries.
  const songs = new Map<string, (typeof eligibleRevisions)[number]>();
  for (const revision of eligibleRevisions) {
    if (!songs.has(revision.arrangement.songId)) songs.set(revision.arrangement.songId, revision);
  }
  const songRevisions = [...songs.values()];

  const existingForDate = await db.dailyPuzzle.findUnique({
    where: { dateKey },
    select: {
      id: true,
      revisionId: true,
      published: true,
      _count: { select: { attempts: true } },
    },
  });
  if (existingForDate?.published && existingForDate._count.attempts > 0) return null;

  const recentLimit = Math.max(0, songRevisions.length - 1);
  const recentRows = recentLimit > 0
    ? await db.dailyPuzzle.findMany({
        where: {
          published: true,
          dateKey: { lt: dateKey },
        },
        orderBy: { dateKey: "desc" },
        take: recentLimit,
        select: { revision: { select: { arrangement: { select: { songId: true } } } } },
      })
    : [];
  const recentSongs = new Set(recentRows.map((row) => row.revision.arrangement.songId));
  const freshPool = songRevisions.filter((revision) => !recentSongs.has(revision.arrangement.songId));
  const pool = freshPool.length > 0 ? freshPool : songRevisions;
  const digest = createHash("sha256").update(`rolling-daily:${dateKey}`).digest();
  const chosen = pool[digest.readUInt32BE(0) % pool.length];
  if (!chosen) return null;

  if (existingForDate && existingForDate._count.attempts === 0) {
    const preScheduledEligible = eligibleRevisions.some(
      (revision) => revision.id === existingForDate.revisionId,
    );
    return db.dailyPuzzle.update({
      where: { id: existingForDate.id },
      data: {
        revisionId: preScheduledEligible ? existingForDate.revisionId : chosen.id,
        published: true,
      },
      include: dailyPuzzleInclude,
    });
  }
  if (existingForDate) return null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const aggregate = await db.dailyPuzzle.aggregate({ _max: { puzzleNumber: true } });
    const nextPuzzleNumber = (aggregate._max.puzzleNumber ?? 0) + 1;
    try {
      return await db.dailyPuzzle.create({
        data: {
          dateKey,
          puzzleNumber: nextPuzzleNumber,
          revisionId: chosen.id,
          published: true,
        },
        include: dailyPuzzleInclude,
      });
    } catch (error) {
      const raced = await db.dailyPuzzle.findFirst({
        where: {
          dateKey,
          published: true,
          revision: currentPlayerRevisionWhere(access),
        },
        include: dailyPuzzleInclude,
      });
      if (raced) return raced;
      const code = typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      if (code !== "P2002" || attempt === 2) {
        throw error;
      }
    }
  }
  return null;
}

async function terminalResult(
  attempt: AttemptRecord,
  access: PlayerAccessContext,
): Promise<TerminalResult> {
  const song = attempt.revision.arrangement.song;
  const artworkUrl = (() => {
    if (!song.artworkPath) return null;
    if (song.artworkPath.startsWith("/") || /^https?:\/\//u.test(song.artworkPath)) return song.artworkPath;
    const grant = createArtworkGrant({
      sessionId: attempt.sessionId,
      attemptId: attempt.id,
      version: attempt.version,
    });
    return `/api/artwork/${encodeURIComponent(grant.token)}`;
  })();
  const db = await database();
  let percentile: number | null = null;
  const terminalScores = await db.attempt.findMany({
    where: {
      revisionId: attempt.revisionId,
      status: { in: ["SOLVED", "FAILED"] },
    },
    select: { score: true },
  });
  if (terminalScores.length >= productConfig.limits.percentileMinimumAttempts) {
    const atOrBelow = terminalScores.filter(({ score }) => score <= attempt.score).length;
    percentile = Math.round((atOrBelow / terminalScores.length) * 100);
  }

  let streak = 0;
  if (attempt.mode === "DAILY" && attempt.status === "SOLVED") {
    const completed = await db.attempt.findMany({
      where: { sessionId: attempt.sessionId, mode: "DAILY", status: "SOLVED" },
      include: { dailyPuzzle: true },
      orderBy: { dailyPuzzle: { dateKey: "desc" } },
    });
    const published = await db.dailyPuzzle.findMany({
      where: {
        published: true,
        revision: currentPlayerRevisionWhere(access),
      },
      select: { dateKey: true },
      orderBy: { dateKey: "desc" },
    });
    const solvedDays = new Set(completed.flatMap((item) => item.dailyPuzzle ? [item.dailyPuzzle.dateKey] : []));
    const currentIndex = published.findIndex((item) => item.dateKey === attempt.dailyPuzzle?.dateKey);
    for (const item of published.slice(Math.max(0, currentIndex))) {
      if (!solvedDays.has(item.dateKey)) break;
      streak += 1;
    }
  }

  const filled = "▰".repeat(attempt.revealedCount);
  const empty = "▱".repeat(Math.max(0, attempt.revision.stems.length - attempt.revealedCount));
  const puzzleLabel = attempt.dailyPuzzle ? ` #${attempt.dailyPuzzle.puzzleNumber}` : "";
  const shareText = [
    `${productConfig.sharePrefix}${puzzleLabel}`,
    `${attempt.score} / ${attempt.baseScoreSnapshot}`,
    `Cues ${filled}${empty}`,
    `${attempt.wrongGuessCount} ${attempt.wrongGuessCount === 1 ? "miss" : "misses"} · ${attempt.hintCount} ${attempt.hintCount === 1 ? "hint" : "hints"}`,
    ...(streak > 0 ? [`${streak}-day streak`] : []),
  ].join("\n");

  return {
    answer: buildTerminalAnswerDetails({
      title: song.title,
      artist: song.artist.name,
      album: song.album,
      releaseYear: song.releaseYear,
      youtubeViewCount: song.youtubeViewCount,
      youtubeViewsVerified: song.youtubeViewsVerified,
      youtubeVideoId: song.youtubeVideoId,
      demo: song.demo,
      genre: song.genres[0]?.genre.label ?? "Other",
      artworkUrl,
      externalUrl: song.externalUrl,
    }),
    score: attempt.score,
    stemsRevealed: attempt.revealedCount,
    wrongGuesses: attempt.wrongGuessCount,
    hintsUsed: attempt.hintCount,
    streak,
    percentile,
    shareText,
  };
}

export async function toAttemptSnapshot(
  attempt: AttemptRecord,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<AttemptSnapshot> {
  const isTerminal = attempt.status !== "ACTIVE";
  const rightsActive = revisionPermitsPlayerAccess(attempt.revision, access);
  if (!rightsActive) {
    // Never let a direct service caller serialize terminal answer metadata (or
    // even a grantless snapshot) after its request-scoped access has expired.
    throw new AttemptServiceError("NOT_FOUND", "Attempt not found");
  }
  const visibleStems = isTerminal
    ? attempt.revision.stems
    : attempt.revision.stems.slice(0, attempt.revealedCount);
  const media = visibleStems.map((stem) => {
    const grant = createMediaGrant({
      sessionId: attempt.sessionId,
      attemptId: attempt.id,
      slot: stem.slot,
      version: attempt.version,
    });
    return {
      slot: stem.slot,
      url: `/api/media/${encodeURIComponent(grant.token)}`,
      expiresAt: grant.expiresAt,
    };
  });
  const day = dateContext();
  const publicPuzzle: PublicPuzzle = {
    puzzleKey: hashOpaqueToken(`attempt-puzzle:${attempt.dailyPuzzleId ?? attempt.id}`).slice(0, 24),
    puzzleNumber: attempt.dailyPuzzle?.puzzleNumber ?? 0,
    dateKey: attempt.dailyPuzzle?.dateKey ?? day.dateKey,
    nextRolloverAt: day.nextRolloverAt,
    durationSeconds: attempt.revision.durationMs / 1000,
    releaseYear: attempt.revision.arrangement.song.releaseYear,
    youtubeViewCount: serializeVerifiedYouTubeViewCount(attempt.revision.arrangement.song),
    slots: attempt.revision.stems.map((stem) => ({
      slot: stem.slot,
      instrument: stem.instrument,
      label: stem.label,
    })),
    scoring: rulesFromAttempt(attempt),
  };

  return {
    id: attempt.id,
    mode: mode(attempt.mode),
    status: status(attempt.status),
    version: attempt.version,
    puzzle: publicPuzzle,
    revealedCount: attempt.revealedCount,
    score: attempt.score,
    guesses: attempt.guesses.map((guess) => ({
      id: guess.id,
      submittedText: guess.submittedText,
      correct: guess.correct,
      createdAt: guess.createdAt.toISOString(),
    })),
    hints: attempt.hintUses.map((use) => {
      const hint = attempt.revision.hints.find((candidate) => candidate.id === use.hintId);
      return {
        type: hint?.type ?? "CLUE",
        content: hint?.content ?? "",
        penalty: use.penalty,
      };
    }),
    media,
    ...(isTerminal ? { result: await terminalResult(attempt, access) } : {}),
  };
}

export async function loadOwnedAttempt(
  attemptId: string,
  sessionId: string,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<AttemptRecord> {
  const db = await database();
  let attempt = await db.attempt.findFirst({
    where: { id: attemptId, sessionId },
    include: attemptInclude,
  });
  if (!attempt) throw new AttemptServiceError("NOT_FOUND", "Attempt not found");
  if (
    attempt.revision.arrangement.status === "PRIVATE"
    && !revisionPermitsPlayerAccess(attempt.revision, access)
  ) {
    // Losing a hosted access gate (cookie expiry, flag removal, or managed-pack
    // retirement) is not a game-state transition. Conceal the attempt without
    // permanently failing it so it can be restored if access returns.
    throw new AttemptServiceError("NOT_FOUND", "Attempt not found");
  }
  const { dateKey } = dateContext();
  if (
    attempt.mode === "DAILY"
    && attempt.status === "ACTIVE"
    && attempt.dailyPuzzle?.published
    && attempt.dailyPuzzle.dateKey < dateKey
  ) {
    await db.attempt.updateMany({
      where: {
        id: attempt.id,
        sessionId,
        status: "ACTIVE",
        dailyPuzzle: { published: true, dateKey: { lt: dateKey } },
      },
      data: {
        status: "FAILED",
        score: 0,
        completedAt: new Date(),
        version: { increment: 1 },
      },
    });
    attempt = await db.attempt.findFirst({
      where: { id: attemptId, sessionId },
      include: attemptInclude,
    });
    if (!attempt) throw new AttemptServiceError("NOT_FOUND", "Attempt not found");
  }
  const revisionIsAccessible = Boolean(await db.arrangementRevision.findFirst({
    where: {
      id: attempt.revisionId,
      AND: [currentPlayerRevisionWhere(access)],
    },
    select: { id: true },
  }));
  if (!revisionIsAccessible) {
    if (attempt.status === "ACTIVE") {
      await db.attempt.updateMany({
        where: { id: attempt.id, sessionId, status: "ACTIVE", version: attempt.version },
        data: { status: "FAILED", score: 0, completedAt: new Date(), version: { increment: 1 } },
      });
    }
    // Deliberately indistinguishable from an unknown or differently-owned
    // attempt. In particular, never serialize terminal answer metadata for a
    // revision whose player access has since been revoked.
    throw new AttemptServiceError("NOT_FOUND", "Attempt not found");
  }
  return attempt;
}

export async function startDailyAttempt(
  sessionId: string,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<AttemptSnapshot> {
  const puzzle = await getTodayPuzzle(access);
  if (!puzzle) throw new AttemptServiceError("NOT_FOUND", "No published puzzle is scheduled for today");
  const db = await database();
  const existing = await db.attempt.findFirst({
    where: { sessionId, dailyPuzzleId: puzzle.id },
    include: attemptInclude,
  });
  if (existing) return toAttemptSnapshot(existing, access);

  const created = await db.attempt.create({
    data: {
      sessionId,
      revisionId: puzzle.revisionId,
      dailyPuzzleId: puzzle.id,
      mode: "DAILY",
      score: puzzle.revision.baseScore,
      baseScoreSnapshot: puzzle.revision.baseScore,
      extraStemPenaltySnapshot: puzzle.revision.extraStemPenalty,
      wrongGuessPenaltySnapshot: puzzle.revision.wrongGuessPenalty,
      defaultHintPenaltySnapshot: puzzle.revision.defaultHintPenalty,
      minimumSolvedScoreSnapshot: puzzle.revision.minimumSolvedScore,
    },
    include: attemptInclude,
  }).catch(async () => {
    const raced = await db.attempt.findFirst({
      where: { sessionId, dailyPuzzleId: puzzle.id },
      include: attemptInclude,
    });
    if (!raced) throw new Error("Unable to create daily attempt");
    return raced;
  });
  return toAttemptSnapshot(created, access);
}

type PracticeFilters = {
  minimumViews?: number;
  genre?: string;
  decade?: number;
  difficulty?: string;
  packSlug?: string;
  instrumentCount?: number;
  completion?: "ALL" | "UNPLAYED" | "COMPLETED";
  excludeRevisionIds?: readonly string[];
};

export async function selectPracticeAttempt(
  sessionId: string,
  filters: PracticeFilters,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<AttemptSnapshot> {
  const db = await database();
  const attempted = await db.attempt.findMany({
    where: { sessionId, mode: "PRACTICE" },
    select: { revisionId: true, status: true },
  });
  const attemptedIds = new Set(attempted.map((item) => item.revisionId));
  const completedIds = new Set(attempted.filter((item) => item.status !== "ACTIVE").map((item) => item.revisionId));
  const requestedExclusions = new Set(filters.excludeRevisionIds ?? []);
  const baseWhere: Prisma.ArrangementRevisionWhereInput = {
    AND: [
      currentPlayerRevisionWhere(access),
      {
        selectable: true,
        arrangement: {
          ...(filters.difficulty ? { difficulty: filters.difficulty.toUpperCase() } : {}),
          song: {
            ...(filters.minimumViews ? {
              youtubeViewCount: { gte: BigInt(filters.minimumViews) },
              youtubeViewsVerified: true,
              demo: false,
            } : {}),
            ...(filters.decade ? { releaseYear: { gte: filters.decade, lt: filters.decade + 10 } } : {}),
            ...(filters.genre ? { genres: { some: { genre: { slug: normalizeCatalogueText(filters.genre).replaceAll(" ", "-") } } } } : {}),
          },
        },
      },
    ],
  };
  const completion = filters.completion ?? "ALL";
  const completionAllows = (revisionId: string) => completion === "COMPLETED"
    ? completedIds.has(revisionId)
    : completion === "UNPLAYED"
      ? !attemptedIds.has(revisionId)
      : true;
  const stemCountAllows = (count: number) => filters.instrumentCount === undefined || count === filters.instrumentCount;
  let ordered: Array<{ id: string; stemCount: number }>;
  if (filters.packSlug) {
    const items = await db.packItem.findMany({
      where: { pack: { slug: filters.packSlug, published: true }, revision: baseWhere },
      include: { revision: { select: { id: true, _count: { select: { stems: true } } } } },
      orderBy: { position: "asc" },
    });
    ordered = items.map((item) => ({ id: item.revision.id, stemCount: item.revision._count.stems }));
  } else {
    const revisions = await db.arrangementRevision.findMany({
      where: baseWhere,
      select: { id: true, _count: { select: { stems: true } } },
      orderBy: { createdAt: "asc" },
    });
    ordered = revisions.map((revision) => ({ id: revision.id, stemCount: revision._count.stems }));
  }
  const eligible = ordered.filter((item) => completionAllows(item.id) && stemCountAllows(item.stemCount));
  const firstPass = eligible.filter((item) =>
    !requestedExclusions.has(item.id) && (completion !== "ALL" || !attemptedIds.has(item.id)),
  );
  const pool = firstPass.length
    ? firstPass
    : completion === "ALL"
      ? eligible.filter((item) => !requestedExclusions.has(item.id))
      : [];
  if (!pool.length) throw new AttemptServiceError("NOT_FOUND", "No practice puzzle matches those filters");
  const choice = filters.packSlug ? pool[0] : pool[Math.floor(Math.random() * pool.length)];
  if (!choice) throw new AttemptServiceError("NOT_FOUND", "No practice puzzle matches those filters");
  return createAttemptForRevision(sessionId, choice.id, "PRACTICE", undefined, access);
}

async function createAttemptForRevision(
  sessionId: string,
  revisionId: string,
  attemptMode: "PRACTICE" | "PARTY",
  party?: { sessionId: string; roundIndex: number },
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<AttemptSnapshot> {
  const db = await database();
  const revision = await db.arrangementRevision.findFirst({
    where: {
      id: revisionId,
      AND: [currentPlayerRevisionWhere(access)],
    },
  });
  if (!revision) throw new AttemptServiceError("NOT_FOUND", "Playable arrangement not found");
  const created = await db.attempt.create({
    data: {
      sessionId,
      revisionId,
      mode: attemptMode,
      score: revision.baseScore,
      baseScoreSnapshot: revision.baseScore,
      extraStemPenaltySnapshot: revision.extraStemPenalty,
      wrongGuessPenaltySnapshot: revision.wrongGuessPenalty,
      defaultHintPenaltySnapshot: revision.defaultHintPenalty,
      minimumSolvedScoreSnapshot: revision.minimumSolvedScore,
      ...(party ? { partySessionId: party.sessionId, partyRoundIndex: party.roundIndex } : {}),
    },
    include: attemptInclude,
  });
  return toAttemptSnapshot(created, access);
}

async function isAmbiguousTitle(
  normalized: string,
  songId: string,
  access: PlayerAccessContext,
): Promise<boolean> {
  const db = await database();
  const matches = await db.answerVariant.findMany({
    where: {
      normalizedValue: normalized,
      kind: "TITLE",
      song: currentPlayerSongWhere(access),
    },
    select: { songId: true },
    distinct: ["songId"],
  });
  return matches.some((match) => match.songId !== songId);
}

export async function mutateAttempt(input: {
  attemptId: string;
  sessionId: string;
  requestId: string;
  expectedVersion: number;
  action: "GUESS" | "REVEAL" | "HINT";
  text?: string;
  candidateToken?: string;
  giveUp?: boolean;
}, access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS): Promise<AttemptSnapshot> {
  const db = await database();
  let attempt = await loadOwnedAttempt(input.attemptId, input.sessionId, access);
  const previousAction = await db.attemptAction.findUnique({
    where: { attemptId_requestId: { attemptId: attempt.id, requestId: input.requestId } },
  });
  const precondition = mutationPrecondition({
    requestAlreadyApplied: Boolean(previousAction),
    status: status(attempt.status),
    actualVersion: attempt.version,
    expectedVersion: input.expectedVersion,
  });
  if (precondition === "IDEMPOTENT") return toAttemptSnapshot(attempt, access);
  if (precondition === "VERSION_CONFLICT") {
    throw new AttemptServiceError("VERSION_CONFLICT", "Attempt changed in another tab", await toAttemptSnapshot(attempt, access));
  }
  if (precondition === "TERMINAL") {
    throw new AttemptServiceError("TERMINAL_ATTEMPT", "Attempt is already complete", await toAttemptSnapshot(attempt, access));
  }

  let domainAction: AttemptDomainAction;
  let guessData: { submittedText: string; normalizedText: string; correct: boolean } | undefined;
  let hintData: { hintId: string; position: number; penalty: number } | undefined;

  if (input.action === "GUESS") {
    const submittedText = input.text?.trim() || "Selected answer";
    const normalizedText = normalizeCatalogueText(input.text ?? `candidate:${input.candidateToken ?? ""}`);
    if (isSemanticDuplicate(attempt.guesses.map((guess) => guess.normalizedText), normalizedText)) {
      throw new AttemptServiceError("DUPLICATE_GUESS", "That answer has already been tried", await toAttemptSnapshot(attempt, access));
    }
    const song = attempt.revision.arrangement.song;
    const selected = input.candidateToken ? parseCandidateToken(input.candidateToken) : null;
    let correct = selected?.songId === song.id;
    if (!input.candidateToken && input.text) {
      const answer = {
        title: song.title,
        titleAliases: song.answerVariants.filter((variant) => variant.kind === "TITLE").map((variant) => variant.value),
        artist: song.artist.name,
        artistAliases: song.artist.aliases.map((alias) => alias.value),
      };
      correct = acceptedAnswerKeys(answer).has(normalizedText);
      const titleOnly = new Set([
        normalizeCatalogueText(song.title),
        ...song.answerVariants.filter((variant) => variant.kind === "TITLE").map((variant) => variant.normalizedValue),
      ]).has(normalizedText);
      if (correct && titleOnly && await isAmbiguousTitle(normalizedText, song.id, access)) {
        throw new AttemptServiceError("BAD_REQUEST", "That title is ambiguous; choose a catalogue result or include the artist");
      }
    }
    guessData = { submittedText, normalizedText, correct };
    domainAction = { type: correct ? "CORRECT_GUESS" : "WRONG_GUESS" };
  } else if (input.action === "HINT") {
    const hint = attempt.revision.hints[attempt.hintUses.length];
    if (!hint) throw new AttemptServiceError("NO_HINT", "No more hints are available", await toAttemptSnapshot(attempt, access));
    hintData = { hintId: hint.id, position: hint.position, penalty: hint.penalty };
    domainAction = { type: "HINT" };
  } else {
    domainAction = { type: input.giveUp ? "GIVE_UP" : "REVEAL" };
  }

  const transition = transitionAttempt({
    status: status(attempt.status),
    version: attempt.version,
    revealedCount: attempt.revealedCount,
    totalStems: attempt.revision.stems.length,
    wrongGuesses: attempt.wrongGuessCount,
    hintPenalties: attempt.hintUses.map((use) => use.penalty),
    availableHintPenalties: attempt.revision.hints.map((hint) => hint.penalty),
    score: attempt.score,
    rules: rulesFromAttempt(attempt),
  }, domainAction);
  if (transition.kind === "NO_HINT") {
    throw new AttemptServiceError("NO_HINT", "No more hints are available", await toAttemptSnapshot(attempt, access));
  }

  await db.$transaction(async (transaction) => {
    const changed = await transaction.attempt.updateMany({
      where: { id: attempt.id, sessionId: input.sessionId, version: input.expectedVersion, status: "ACTIVE" },
      data: {
        status: transition.state.status,
        version: transition.state.version,
        revealedCount: transition.state.revealedCount,
        wrongGuessCount: transition.state.wrongGuesses,
        hintCount: transition.state.hintPenalties.length,
        score: transition.state.score,
        ...(transition.state.status !== "ACTIVE" ? { completedAt: new Date() } : {}),
      },
    });
    if (changed.count !== 1) throw new Error("VERSION_CONFLICT");
    if (guessData) {
      await transaction.guess.create({ data: {
        attemptId: attempt.id,
        submittedText: guessData.submittedText,
        normalizedText: guessData.normalizedText,
        correct: guessData.correct,
        layerNumber: attempt.revealedCount,
      } });
    }
    if (hintData) {
      await transaction.hintUse.create({ data: { attemptId: attempt.id, ...hintData } });
    }
    await transaction.attemptAction.create({ data: {
      attemptId: attempt.id,
      requestId: input.requestId,
      kind: input.action === "REVEAL" && input.giveUp ? "GIVE_UP" : input.action,
      expectedVersion: input.expectedVersion,
      resultVersion: transition.state.version,
      responseJson: JSON.stringify({ version: transition.state.version }),
    } });
  }).catch(async (error: unknown) => {
    if (error instanceof Error && error.message === "VERSION_CONFLICT") {
      attempt = await loadOwnedAttempt(input.attemptId, input.sessionId, access);
      const replayed = await db.attemptAction.findUnique({
        where: { attemptId_requestId: { attemptId: attempt.id, requestId: input.requestId } },
      });
      if (replayed) return;
      throw new AttemptServiceError("VERSION_CONFLICT", "Attempt changed in another tab", await toAttemptSnapshot(attempt, access));
    }
    throw error;
  });

  return toAttemptSnapshot(await loadOwnedAttempt(input.attemptId, input.sessionId, access), access);
}

export async function createPartySession(
  sessionId: string,
  rounds: number,
  packSlug?: string,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
) {
  const db = await database();
  const revisions = await db.arrangementRevision.findMany({
    where: {
      selectable: true,
      AND: [currentPlayerRevisionWhere(access)],
      ...(packSlug ? { packItems: { some: { pack: { slug: packSlug, published: true } } } } : {}),
    },
    select: { id: true },
  });
  if (!revisions.length) throw new AttemptServiceError("NOT_FOUND", "No party puzzles are available");
  const shuffled = [...revisions].sort(() => Math.random() - 0.5);
  const deck = Array.from({ length: rounds }, (_, index) => shuffled[index % shuffled.length]?.id).filter(Boolean) as string[];
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const publicKey = hashOpaqueToken(`party:${sessionId}:${Date.now()}:${Math.random()}`).slice(0, 24);
  const party = await db.partySession.create({
    data: { publicKey, ownerSessionId: sessionId, rounds, deckJson: JSON.stringify(deck), expiresAt },
  });
  return { id: party.publicKey, rounds: party.rounds, createdAt: party.createdAt.toISOString(), expiresAt: party.expiresAt.toISOString() };
}

export async function startPartyRound(
  ownerSessionId: string,
  publicKey: string,
  roundIndex: number,
  replacement?: { replace: true; previousAttemptId: string },
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
) {
  const db = await database();
  const party = await db.partySession.findFirst({
    where: { publicKey, ownerSessionId, expiresAt: { gt: new Date() } },
  });
  if (!party) throw new AttemptServiceError("NOT_FOUND", "Party session not found");
  if (!Number.isInteger(roundIndex) || roundIndex < 0 || roundIndex >= party.rounds) {
    throw new AttemptServiceError("BAD_REQUEST", "Round index is outside this party session");
  }
  let existing = await db.attempt.findFirst({
    where: { partySessionId: party.id, partyRoundIndex: roundIndex, sessionId: ownerSessionId },
    include: attemptInclude,
  });
  if (existing) {
    // Authorize before a replacement can detach the current attempt. This is
    // especially important when the operator cookie expires between rounds.
    existing = await loadOwnedAttempt(existing.id, ownerSessionId, access);
  }
  const deck = JSON.parse(party.deckJson) as string[];
  if (replacement && existing?.id === replacement.previousAttemptId) {
    const alternatives = await db.arrangementRevision.findMany({
      where: {
        id: { not: existing.revisionId },
        selectable: true,
        AND: [currentPlayerRevisionWhere(access)],
      },
      select: { id: true },
    });
    const nextRevision = alternatives[Math.floor(Math.random() * alternatives.length)];
    if (!nextRevision) throw new AttemptServiceError("NOT_FOUND", "No replacement puzzle is available");
    await db.attempt.update({
      where: { id: existing.id },
      data: { partyRoundIndex: null, partySessionId: null },
    });
    deck[roundIndex] = nextRevision.id;
    const previousEvents = JSON.parse(party.eventLogJson) as unknown[];
    await db.partySession.update({
      where: { id: party.id },
      data: {
        deckJson: JSON.stringify(deck),
        eventLogJson: JSON.stringify([...previousEvents, {
          type: "PUZZLE_REPLACED",
          roundIndex,
          previousAttemptId: existing.id,
          at: new Date().toISOString(),
        }]),
      },
    });
    existing = null;
  }
  const snapshot = existing
    ? await toAttemptSnapshot(existing, access)
    : await createAttemptForRevision(
        ownerSessionId,
        deck[roundIndex] ?? "",
        "PARTY",
        { sessionId: party.id, roundIndex },
        access,
      );
  return {
    sessionId: party.publicKey,
    roundIndex,
    attempt: snapshot,
    maxStems: snapshot.puzzle.slots.length,
    currentScore: snapshot.score,
  };
}
