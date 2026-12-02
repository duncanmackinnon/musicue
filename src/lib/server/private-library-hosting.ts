import "server-only";

import { createHash } from "node:crypto";

import { Temporal } from "@js-temporal/polyfill";

import { productConfig } from "@/config/product";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  type HostedPrivateAsset,
  type HostedPrivatePlanItem,
  type HostedPrivateRepository,
  type HostedPrivateRuntime,
  type HostedPrivateStorage,
  type InspectedHostedPrivateObject,
  hostedPrivateBlobPutOptions,
  planHostedPrivateRevisionReconciliation,
} from "@/lib/catalog/private-library-hosting";
import {
  BULK_PRIVATE_LIBRARY_PACK,
  bulkPrivateLibraryDatabaseKeys,
  isLegacyPrivateLibraryArrangement,
} from "@/lib/catalog/private-library-seed";
import {
  planBulkPrivateLibrarySchedule,
  type BulkPrivateLibraryScheduleRow,
} from "@/lib/catalog/private-library-schedule";
import {
  PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
} from "@/lib/catalog/publication";
import { database, disconnectDatabaseForTests } from "@/lib/server/db-core";
import type { Prisma } from "@/lib/server/generated/sqlite/client";
import {
  assertProductionDraftImportMigration,
} from "@/lib/server/production-draft-import";

type Transaction = Prisma.TransactionClient;

async function readAndHashStream(
  stream: ReadableStream<Uint8Array>,
): Promise<{ bytes: number; sha256: string }> {
  const reader = stream.getReader();
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      hash.update(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return { bytes, sha256: hash.digest("hex") };
}

class VercelHostedPrivateStorage implements HostedPrivateStorage {
  constructor(private readonly token?: string) {}

  async preflight(): Promise<void> {
    const { list } = await import("@vercel/blob");
    const result = await list({
      limit: 1,
      prefix: "private/musicue-hosted-v1/",
      token: this.token,
    });
    if (result.blobs.some((blob) =>
      !blob.pathname.startsWith("private/musicue-hosted-v1/"))) {
      throw new Error("Private Blob preflight returned an object outside the hosted prefix.");
    }
  }

  async inspect(storageKey: string): Promise<InspectedHostedPrivateObject | null> {
    const { get } = await import("@vercel/blob");
    const result = await get(storageKey, {
      access: "private",
      useCache: false,
      token: this.token,
    });
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream) {
      throw new Error("Private Blob returned an incomplete hosted object.");
    }
    if (result.blob.pathname !== storageKey) {
      throw new Error("Private Blob returned the wrong hosted pathname.");
    }
    const digest = await readAndHashStream(result.stream);
    if (digest.bytes !== result.blob.size) {
      throw new Error("Private Blob size changed while verifying a hosted object.");
    }
    return {
      bytes: digest.bytes,
      sha256: digest.sha256,
      contentType: result.blob.contentType,
    };
  }

  async putIfAbsent(input: {
    storageKey: string;
    payload: Buffer;
    contentType: "audio/wav";
  }): Promise<void> {
    const { put } = await import("@vercel/blob");
    const uploaded = await put(input.storageKey, input.payload, {
      ...hostedPrivateBlobPutOptions(this.token),
      contentType: input.contentType,
    });
    if (
      uploaded.pathname !== input.storageKey
      || uploaded.contentType !== input.contentType
    ) {
      throw new Error("Private Blob did not preserve the hosted asset identity.");
    }
  }
}

function normalizedUnique(values: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const value of values) {
    const normalized = normalizeCatalogueText(value);
    if (normalized) result.set(normalized, value.normalize("NFKC").trim());
  }
  return result;
}

async function ensureArtist(
  transaction: Transaction,
  item: HostedPrivatePlanItem,
): Promise<{ id: string }> {
  const song = item.candidate.review.song;
  const normalizedName = normalizeCatalogueText(song.artist);
  if (!normalizedName) throw new Error("Reviewed artist has no searchable characters.");
  const matches = await transaction.artist.findMany({
    where: { normalizedName },
    include: { aliases: true },
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  if (matches.length > 1) throw new Error(`Artist identity is ambiguous for ${song.artist}.`);
  const artist = matches[0] ?? await transaction.artist.create({
    data: {
      name: song.artist.normalize("NFKC").trim(),
      normalizedName,
    },
    include: { aliases: true },
  });
  const desiredAliases = normalizedUnique(song.artistAliases);
  const existingAliases = new Set(artist.aliases.map((alias) => alias.normalizedValue));
  for (const [normalizedValue, value] of desiredAliases) {
    if (normalizedValue === normalizedName || existingAliases.has(normalizedValue)) continue;
    await transaction.artistAlias.create({ data: { artistId: artist.id, value, normalizedValue } });
  }
  return artist;
}

function gameplayMetadataMatches(
  item: HostedPrivatePlanItem,
  song: {
    title: string;
    album: string | null;
    releaseYear: number | null;
    releaseYearEvidenceUrl: string | null;
    artistId: string;
  },
  artistId: string,
): boolean {
  const desired = item.candidate.review.song;
  return song.title.normalize("NFKC").trim() === desired.title.normalize("NFKC").trim()
    && (song.album?.normalize("NFKC").trim() ?? null)
      === (desired.album?.normalize("NFKC").trim() ?? null)
    && song.releaseYear === desired.releaseYear
    && song.releaseYearEvidenceUrl === desired.releaseYearEvidenceUrl
    && song.artistId === artistId;
}

async function ensureSong(
  transaction: Transaction,
  item: HostedPrivatePlanItem,
  artistId: string,
) {
  const desired = item.candidate.review.song;
  const keys = bulkPrivateLibraryDatabaseKeys(item.candidate.youtubeVideoId);
  const [bySlug, byVideo] = await Promise.all([
    transaction.song.findUnique({
      where: { slug: keys.songSlug },
      include: {
        arrangements: {
          select: { revisions: { select: { _count: { select: { attempts: true } } } } },
        },
      },
    }),
    transaction.song.findUnique({
      where: { youtubeVideoId: item.candidate.youtubeVideoId },
      select: { id: true, slug: true },
    }),
  ]);
  if (byVideo && byVideo.id !== bySlug?.id) {
    throw new Error(`YouTube identity is already attached to ${byVideo.slug}.`);
  }
  if (bySlug && bySlug.youtubeVideoId !== item.candidate.youtubeVideoId) {
    throw new Error(`Stable song identity collision for ${item.candidate.youtubeVideoId}.`);
  }
  if (bySlug?.demo) throw new Error("Hosted private import may not replace demo content.");
  const attemptCount = bySlug?.arrangements.reduce(
    (total, arrangement) => total + arrangement.revisions.reduce(
      (revisionTotal, revision) => revisionTotal + revision._count.attempts,
      0,
    ),
    0,
  ) ?? 0;
  if (bySlug && attemptCount > 0 && !gameplayMetadataMatches(item, bySlug, artistId)) {
    throw new Error("Hosted gameplay metadata cannot change after an attempt exists.");
  }
  const normalizedTitle = normalizeCatalogueText(desired.title);
  if (!normalizedTitle) throw new Error("Reviewed title has no searchable characters.");
  const data = {
    title: desired.title,
    normalizedTitle,
    artistId,
    releaseYear: desired.releaseYear,
    releaseYearEvidenceUrl: desired.releaseYearEvidenceUrl,
    album: desired.album ?? null,
    externalUrl: `https://www.youtube.com/watch?v=${item.candidate.youtubeVideoId}`,
    youtubeVideoId: item.candidate.youtubeVideoId,
    youtubeViewCount: item.candidate.youtube.viewCount,
    youtubeViewsUpdatedAt: item.candidate.youtube.fetchedAt,
    youtubeViewsVerified: true,
    demo: false,
  };
  const song = bySlug
    ? await transaction.song.update({ where: { id: bySlug.id }, data })
    : await transaction.song.create({ data: { slug: keys.songSlug, ...data } });

  const variants = normalizedUnique([desired.title, ...desired.titleAliases]);
  await transaction.answerVariant.deleteMany({
    where: { songId: song.id, normalizedValue: { notIn: [...variants.keys()] } },
  });
  for (const [normalizedValue, value] of variants) {
    await transaction.answerVariant.upsert({
      where: { songId_normalizedValue: { songId: song.id, normalizedValue } },
      create: { songId: song.id, value, normalizedValue, kind: "TITLE" },
      update: { value, kind: "TITLE" },
    });
  }

  const genreIds: string[] = [];
  for (const label of desired.genres) {
    const slug = normalizeCatalogueText(label).replaceAll(" ", "-");
    if (!slug) throw new Error(`Genre has no searchable characters: ${label}.`);
    const genre = await transaction.genre.upsert({
      where: { slug },
      create: { slug, label },
      update: {},
    });
    genreIds.push(genre.id);
    await transaction.songGenre.upsert({
      where: { songId_genreId: { songId: song.id, genreId: genre.id } },
      create: { songId: song.id, genreId: genre.id },
      update: {},
    });
  }
  await transaction.songGenre.deleteMany({
    where: { songId: song.id, genreId: { notIn: genreIds } },
  });

  const existingRights = await transaction.rightsRecord.findUnique({ where: { songId: song.id } });
  if (existingRights && existingRights.status !== "INTERNAL_TESTING") {
    throw new Error(`Refusing to replace documented rights for ${desired.title}.`);
  }
  const rights = {
    status: "INTERNAL_TESTING",
    sourceUrl: desired.releaseYearEvidenceUrl,
    sourceLabel: "Hosted operator private library",
    jurisdiction: null,
    creatorOwner: null,
    arranger: "MusiCue audio pipeline",
    rationale: "Private authenticated operator playback only; no public distribution rights are claimed.",
    licensor: null,
    evidence: JSON.stringify({
      contract: "musicue-hosted-private-provenance-v1",
      youtubeVideoId: item.candidate.youtubeVideoId,
      catalogueApprovalFingerprint: item.candidate.catalogueApprovalFingerprint,
      artifactFingerprint: item.candidate.recreation.artifactFingerprint,
      sourceFingerprint: item.candidate.sourceFingerprint,
    }),
    validFrom: null,
    validUntil: null,
  };
  await transaction.rightsRecord.upsert({
    where: { songId: song.id },
    create: { songId: song.id, ...rights },
    update: rights,
  });
  return song;
}

async function ensureMediaAsset(
  transaction: Transaction,
  asset: HostedPrivateAsset,
) {
  const metadata = {
    storageKey: asset.storageKey,
    storageKind: "BLOB",
    contentType: asset.contentType,
    bytes: asset.bytes,
    checksumSha256: asset.sha256,
    sampleRate: asset.sampleRate,
    frameCount: asset.frameCount,
    durationMs: asset.durationMs,
    waveformJson: JSON.stringify(asset.waveformPeaks),
    quarantined: false,
  };
  const [byId, byKey] = await Promise.all([
    transaction.mediaAsset.findUnique({ where: { id: asset.assetId } }),
    transaction.mediaAsset.findUnique({ where: { storageKey: asset.storageKey } }),
  ]);
  if ((byId && byId.storageKey !== asset.storageKey) || (byKey && byKey.id !== asset.assetId)) {
    throw new Error(`Hosted media identity collision for ${asset.assetId}.`);
  }
  const existing = byId ?? byKey;
  if (existing) {
    const exact = Object.entries(metadata).every(([key, value]) =>
      existing[key as keyof typeof existing] === value);
    if (!exact) throw new Error(`Immutable hosted media changed for ${asset.assetId}.`);
    return existing;
  }
  return transaction.mediaAsset.create({ data: { id: asset.assetId, ...metadata } });
}

async function ensureArrangementRevision(
  transaction: Transaction,
  item: HostedPrivatePlanItem,
  songId: string,
): Promise<{ status: "created" | "resumed"; revisionId: string }> {
  const keys = bulkPrivateLibraryDatabaseKeys(item.candidate.youtubeVideoId);
  const existingArrangement = await transaction.arrangement.findUnique({
    where: { publicKey: keys.arrangementPublicKey },
    include: {
      revisions: { select: { _count: { select: { attempts: true } } } },
    },
  });
  if (
    existingArrangement
    && (existingArrangement.songId !== songId || existingArrangement.status !== "PRIVATE")
  ) {
    throw new Error(`Refusing to replace unowned arrangement ${keys.arrangementPublicKey}.`);
  }
  if (
    existingArrangement
    && existingArrangement.difficulty !== item.candidate.review.song.difficulty
    && existingArrangement.revisions.some((candidate) => candidate._count.attempts > 0)
  ) {
    throw new Error("Hosted arrangement difficulty cannot change after an attempt exists.");
  }
  const arrangement = await transaction.arrangement.upsert({
    where: { publicKey: keys.arrangementPublicKey },
    create: {
      publicKey: keys.arrangementPublicKey,
      songId,
      status: "PRIVATE",
      difficulty: item.candidate.review.song.difficulty,
    },
    update: {
      songId,
      status: "PRIVATE",
      difficulty: item.candidate.review.song.difficulty,
    },
  });
  let revision = await transaction.arrangementRevision.findUnique({
    where: {
      arrangementId_sourceFingerprint: {
        arrangementId: arrangement.id,
        sourceFingerprint: item.candidate.sourceFingerprint,
      },
    },
    include: { _count: { select: { attempts: true } } },
  });
  const status = revision ? "resumed" as const : "created" as const;
  if (!revision) {
    const latest = await transaction.arrangementRevision.findFirst({
      where: { arrangementId: arrangement.id },
      orderBy: { revisionNumber: "desc" },
      select: { revisionNumber: true },
    });
    revision = await transaction.arrangementRevision.create({
      data: {
        arrangementId: arrangement.id,
        revisionNumber: (latest?.revisionNumber ?? 0) + 1,
        durationMs: 24_000,
        sampleRate: 44_100,
        baseScore: productConfig.scoring.base,
        extraStemPenalty: productConfig.scoring.extraStemPenalty,
        wrongGuessPenalty: productConfig.scoring.wrongGuessPenalty,
        defaultHintPenalty: productConfig.scoring.defaultHintPenalty,
        minimumSolvedScore: productConfig.scoring.minimumSolvedScore,
        sourceFingerprint: item.candidate.sourceFingerprint,
        selectable: true,
        syncConfirmedAt: null,
        publishedAt: null,
      },
      include: { _count: { select: { attempts: true } } },
    });
  } else {
    const definitionMatches = revision.durationMs === 24_000
      && revision.sampleRate === 44_100
      && revision.baseScore === productConfig.scoring.base
      && revision.extraStemPenalty === productConfig.scoring.extraStemPenalty
      && revision.wrongGuessPenalty === productConfig.scoring.wrongGuessPenalty
      && revision.defaultHintPenalty === productConfig.scoring.defaultHintPenalty
      && revision.minimumSolvedScore === productConfig.scoring.minimumSolvedScore
      && revision.syncConfirmedAt === null
      && revision.publishedAt === null;
    if (!definitionMatches) {
      throw new Error(
        revision._count.attempts > 0
          ? "An attempted hosted revision has a different immutable scoring definition."
          : "A hosted revision has a different immutable scoring definition.",
      );
    }
    revision = await transaction.arrangementRevision.update({
      where: { id: revision.id },
      data: {
        selectable: true,
      },
      include: { _count: { select: { attempts: true } } },
    });
  }
  await transaction.arrangementRevision.updateMany({
    where: { arrangementId: arrangement.id, id: { not: revision.id }, selectable: true },
    data: { selectable: false },
  });

  const attempted = revision._count.attempts > 0;
  if (attempted) {
    const [stems, hints] = await Promise.all([
      transaction.stem.findMany({
        where: { revisionId: revision.id },
        orderBy: { slot: "asc" },
        include: { mediaAsset: true },
      }),
      transaction.hint.findMany({ where: { revisionId: revision.id }, orderBy: { position: "asc" } }),
    ]);
    const unchangedStems = stems.length === item.assets.length && item.assets.every((asset, index) => {
      const current = stems[index];
      return current?.slot === asset.slot
        && current.instrument === asset.label
        && current.label === asset.label
        && current.mediaAsset.storageKey === asset.storageKey
        && current.mediaAsset.checksumSha256 === asset.sha256;
    });
    const unchangedHints = hints.length === item.candidate.hints.length
      && item.candidate.hints.every((hint, index) => {
        const current = hints[index];
        return current?.position === hint.position
          && current.type === hint.type
          && current.content === hint.content
          && current.penalty === hint.penalty;
      });
    if (!unchangedStems || !unchangedHints) {
      throw new Error("A hosted revision with attempts cannot change audio or hints.");
    }
    return { status, revisionId: revision.id };
  }

  await transaction.stem.deleteMany({
    where: { revisionId: revision.id, slot: { notIn: item.assets.map((asset) => asset.slot) } },
  });
  for (const asset of item.assets) {
    const media = await ensureMediaAsset(transaction, asset);
    await transaction.stem.upsert({
      where: { revisionId_slot: { revisionId: revision.id, slot: asset.slot } },
      create: {
        revisionId: revision.id,
        mediaAssetId: media.id,
        slot: asset.slot,
        instrument: asset.label,
        label: asset.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
      update: {
        mediaAssetId: media.id,
        instrument: asset.label,
        label: asset.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
    });
  }
  await transaction.hint.deleteMany({
    where: {
      revisionId: revision.id,
      position: { notIn: item.candidate.hints.map((hint) => hint.position) },
    },
  });
  for (const hint of item.candidate.hints) {
    await transaction.hint.upsert({
      where: { revisionId_position: { revisionId: revision.id, position: hint.position } },
      create: { revisionId: revision.id, ...hint },
      update: { type: hint.type, content: hint.content, penalty: hint.penalty },
    });
  }
  return { status, revisionId: revision.id };
}

function canonicalDate(): string {
  const timeZone = process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone;
  return Temporal.Now.instant().toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

class PrismaHostedPrivateRepository implements HostedPrivateRepository {
  async preflight(): Promise<void> {
    const db = await database();
    const migrations = await db.$queryRawUnsafe<Array<{
      migration_name: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
    }>>(
      "SELECT migration_name, finished_at, rolled_back_at FROM \"_prisma_migrations\" WHERE migration_name = '20260811010000_bulk_private_library'",
    );
    assertProductionDraftImportMigration(migrations);
    await db.$transaction([
      db.song.findFirst({ select: { id: true, youtubeVideoId: true, youtubeViewCount: true } }),
      db.arrangementRevision.findFirst({
        select: { id: true, sourceFingerprint: true, selectable: true, publishedAt: true },
      }),
      db.mediaAsset.findFirst({
        select: { id: true, storageKey: true, storageKind: true, quarantined: true },
      }),
      db.dailyPuzzle.findFirst({ select: { id: true, dateKey: true, revisionId: true } }),
      db.pack.findFirst({ select: { id: true, slug: true } }),
    ]);
  }

  async upsertPrivateItem(
    item: HostedPrivatePlanItem,
  ): Promise<{ status: "created" | "resumed"; revisionId: string }> {
    const db = await database();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await db.$transaction(async (transaction) => {
          const artist = await ensureArtist(transaction, item);
          const song = await ensureSong(transaction, item, artist.id);
          return ensureArrangementRevision(transaction, item, song.id);
        }, {
          isolationLevel: "Serializable",
          maxWait: 10_000,
          timeout: 60_000,
        });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if ((code !== "P2034" && code !== "P2002") || attempt === 3) throw error;
      }
    }
    throw new Error("Hosted private transaction retry budget was exhausted.");
  }

  async reconcilePackAndSchedule(input: {
    eligibleRevisionIds: readonly string[];
    authoritativeFullRun: boolean;
  }): Promise<{
    playableRevisions: number;
    scheduledChanges: number;
    retiredRevisions: number;
  }> {
    const db = await database();
    return db.$transaction(async (transaction) => {
      const candidates = await transaction.arrangementRevision.findMany({
        where: {
          sourceFingerprint: { startsWith: PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX },
        },
        select: {
          id: true,
          sourceFingerprint: true,
          selectable: true,
          arrangement: {
            select: {
              publicKey: true,
              status: true,
              song: {
                select: {
                  youtubeVideoId: true,
                  releaseYear: true,
                  youtubeViewCount: true,
                  youtubeViewsVerified: true,
                  normalizedTitle: true,
                  artist: { select: { normalizedName: true } },
                  rights: { select: { status: true } },
                },
              },
            },
          },
          stems: {
            select: { mediaAsset: { select: { storageKind: true, quarantined: true } } },
          },
        },
      });
      const activeDailyRows = await transaction.dailyPuzzle.findMany({
        where: { dateKey: canonicalDate(), published: true, attempts: { some: {} } },
        select: { revisionId: true },
      });
      const reconciliation = planHostedPrivateRevisionReconciliation({
        eligibleRevisionIds: input.eligibleRevisionIds,
        retainedDailyRevisionIds: activeDailyRows.map((row) => row.revisionId),
        authoritativeFullRun: input.authoritativeFullRun,
        candidates: candidates.map((revision) => ({
          id: revision.id,
          sourceFingerprint: revision.sourceFingerprint,
          selectable: revision.selectable,
          arrangementStatus: revision.arrangement.status,
          arrangementPublicKey: revision.arrangement.publicKey,
          youtubeVideoId: revision.arrangement.song.youtubeVideoId,
          rightsStatus: revision.arrangement.song.rights?.status ?? null,
          releaseYear: revision.arrangement.song.releaseYear,
          normalizedArtist: revision.arrangement.song.artist.normalizedName,
          normalizedTitle: revision.arrangement.song.normalizedTitle,
          youtubeViewsVerified: revision.arrangement.song.youtubeViewsVerified,
          youtubeViewCount: revision.arrangement.song.youtubeViewCount,
          stemCount: revision.stems.length,
          allStemsArePlayableBlobs: revision.stems.every((stem) =>
            stem.mediaAsset.storageKind === "BLOB" && !stem.mediaAsset.quarantined),
        })),
      });
      const revisionIds = reconciliation.playableRevisionIds;
      const retired = reconciliation.omittedManagedRevisionIds.length === 0
        ? { count: 0 }
        : await transaction.arrangementRevision.updateMany({
          where: {
            id: { in: reconciliation.omittedManagedRevisionIds },
            selectable: true,
          },
          data: { selectable: false },
        });

      const existingPack = await transaction.pack.findUnique({
        where: { slug: BULK_PRIVATE_LIBRARY_PACK.slug },
      });
      if (
        existingPack
        && (
          existingPack.title !== BULK_PRIVATE_LIBRARY_PACK.title
          || existingPack.description !== BULK_PRIVATE_LIBRARY_PACK.description
        )
      ) {
        throw new Error(`Refusing to replace unowned pack ${BULK_PRIVATE_LIBRARY_PACK.slug}.`);
      }
      const pack = await transaction.pack.upsert({
        where: { slug: BULK_PRIVATE_LIBRARY_PACK.slug },
        create: { ...BULK_PRIVATE_LIBRARY_PACK, published: revisionIds.length > 0 },
        update: { ...BULK_PRIVATE_LIBRARY_PACK, published: revisionIds.length > 0 },
      });
      await transaction.packItem.deleteMany({ where: { packId: pack.id } });
      for (const [position, revisionId] of revisionIds.entries()) {
        await transaction.packItem.create({ data: { packId: pack.id, revisionId, position } });
      }

      const scheduleRows = await transaction.dailyPuzzle.findMany({
        select: {
          id: true,
          dateKey: true,
          puzzleNumber: true,
          revisionId: true,
          published: true,
          _count: { select: { attempts: true } },
          revision: {
            select: {
              sourceFingerprint: true,
              arrangement: {
                select: {
                  publicKey: true,
                  song: { select: { youtubeVideoId: true } },
                },
              },
              stems: { select: { mediaAsset: { select: { storageKey: true } } } },
            },
          },
        },
      });
      const rows: BulkPrivateLibraryScheduleRow[] = scheduleRows.map((row) => {
        const videoId = row.revision.arrangement.song.youtubeVideoId;
        const hosted = Boolean(
          videoId
          && row.revision.sourceFingerprint?.startsWith(
            PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
          )
          && row.revision.arrangement.publicKey
            === bulkPrivateLibraryDatabaseKeys(videoId).arrangementPublicKey,
        );
        const legacy = isLegacyPrivateLibraryArrangement({
          publicKey: row.revision.arrangement.publicKey,
          stemStorageKeys: row.revision.stems.map((stem) => stem.mediaAsset.storageKey),
        });
        return {
          id: row.id,
          dateKey: row.dateKey,
          puzzleNumber: row.puzzleNumber,
          revisionId: row.revisionId,
          published: row.published,
          attemptCount: row._count.attempts,
          ownership: hosted ? "BULK" : legacy ? "LEGACY" : "OTHER",
        };
      });
      const schedule = planBulkPrivateLibrarySchedule({
        revisionIds,
        today: canonicalDate(),
        rows,
      });
      for (const update of schedule.updates) {
        await transaction.dailyPuzzle.update({
          where: { id: update.id },
          data: { revisionId: update.revisionId, published: update.published },
        });
      }
      for (const create of schedule.creates) {
        await transaction.dailyPuzzle.create({ data: create });
      }
      return {
        playableRevisions: revisionIds.length,
        scheduledChanges: schedule.updates.length + schedule.creates.length,
        retiredRevisions: retired.count,
      };
    }, {
      isolationLevel: "Serializable",
      maxWait: 10_000,
      timeout: 60_000,
    });
  }
}

export async function createHostedPrivateRuntime(
  environment: Record<string, string | undefined> = process.env,
): Promise<HostedPrivateRuntime> {
  const token = environment.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token && !(environment.VERCEL_OIDC_TOKEN && environment.BLOB_STORE_ID)) {
    throw new Error("Blob credentials are required.");
  }
  return {
    storage: new VercelHostedPrivateStorage(token),
    repository: new PrismaHostedPrivateRepository(),
    close: disconnectDatabaseForTests,
  };
}
