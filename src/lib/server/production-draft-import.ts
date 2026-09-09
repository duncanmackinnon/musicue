import "server-only";

import { createHash } from "node:crypto";

import { productConfig } from "@/config/product";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import { productionDraftSourceFingerprint } from "@/lib/catalog/publication";
import type {
  InspectedQuarantineObject,
  ProductionDraftAsset,
  ProductionDraftBundleItem,
  ProductionDraftImportRuntime,
  ProductionDraftRepository,
  ProductionQuarantineStorage,
} from "@/lib/catalog/private-library-production-import";
import { database, disconnectDatabaseForTests } from "@/lib/server/db-core";
import type { Prisma } from "@/lib/server/generated/sqlite/client";

type Transaction = Prisma.TransactionClient;

export const PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION =
  "20260811010000_bulk_private_library";

export function assertProductionDraftImportMigration(
  rows: Array<{
    migration_name: string;
    finished_at: Date | null;
    rolled_back_at: Date | null;
  }>,
): void {
  const required = rows.find(
    (row) => row.migration_name === PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION,
  );
  if (!required || required.finished_at === null || required.rolled_back_at !== null) {
    throw new Error(
      `Production PostgreSQL is missing completed migration ${PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION}.`,
    );
  }
}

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

class VercelProductionQuarantineStorage implements ProductionQuarantineStorage {
  async preflight(): Promise<void> {
    const { list } = await import("@vercel/blob");
    const result = await list({
      limit: 1,
      prefix: "quarantine/musicue-draft-v1/",
    });
    const unexpected = result.blobs.find(
      (blob) => !blob.pathname.startsWith("quarantine/musicue-draft-v1/"),
    );
    if (unexpected) {
      throw new Error("Private Blob preflight returned an object outside the quarantine prefix.");
    }
  }

  async inspect(storageKey: string): Promise<InspectedQuarantineObject | null> {
    const { get } = await import("@vercel/blob");
    const result = await get(storageKey, { access: "private", useCache: false });
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream) {
      throw new Error(`Private Blob returned an incomplete response for ${storageKey}.`);
    }
    if (result.blob.pathname !== storageKey) {
      throw new Error(`Private Blob returned the wrong pathname for ${storageKey}.`);
    }
    const digest = await readAndHashStream(result.stream);
    if (digest.bytes !== result.blob.size) {
      throw new Error(`Private Blob size changed while reading ${storageKey}.`);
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
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: input.contentType,
      cacheControlMaxAge: 60,
      maximumSizeInBytes: productConfig.limits.maxStemBytes,
      multipart: input.payload.byteLength > 4 * 1024 * 1024,
    });
    if (uploaded.pathname !== input.storageKey || uploaded.contentType !== input.contentType) {
      throw new Error(`Private Blob did not preserve the quarantine identity for ${input.storageKey}.`);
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

function revisionHasExternalState(revision: {
  selectable: boolean;
  publishedAt: Date | null;
  syncConfirmedAt: Date | null;
  _count: { attempts: number; dailyPuzzles: number; packItems: number };
}): boolean {
  return Boolean(
    revision.selectable
    || revision.publishedAt
    || revision.syncConfirmedAt
    || revision._count.attempts
    || revision._count.dailyPuzzles
    || revision._count.packItems,
  );
}

async function ensureArtist(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
): Promise<{ id: string }> {
  const normalizedName = normalizeCatalogueText(item.catalogue.artist);
  if (!normalizedName) throw new Error("Reviewed artist has no searchable characters.");
  const artistInclude = {
    aliases: true,
    songs: {
      select: {
        arrangements: {
          select: {
            status: true,
            revisions: {
              select: {
                publishedAt: true,
                selectable: true,
                syncConfirmedAt: true,
                _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
              },
            },
          },
        },
      },
    },
  } satisfies Prisma.ArtistInclude;
  const matches = await transaction.artist.findMany({
    where: { normalizedName },
    include: artistInclude,
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  if (matches.length > 1) {
    throw new Error(`Artist identity is ambiguous for ${item.catalogue.artist}.`);
  }
  const desiredName = item.catalogue.artist.normalize("NFKC").trim();
  let artist = matches[0];
  if (!artist) {
    artist = await transaction.artist.create({
      data: { name: desiredName, normalizedName },
      include: artistInclude,
    });
  }
  const externallyUsed = artist.songs.some((song) => song.arrangements.some((arrangement) =>
    arrangement.status !== "DRAFT"
    || ("revisions" in arrangement && arrangement.revisions.some(revisionHasExternalState))));
  if (artist.name.normalize("NFKC").trim() !== desiredName) {
    if (externallyUsed) {
      throw new Error(`Refusing to rename an artist used outside draft content: ${desiredName}.`);
    }
    await transaction.artist.update({ where: { id: artist.id }, data: { name: desiredName } });
  }
  const desiredAliases = normalizedUnique(item.catalogue.artistAliases);
  const existingAliases = new Set(artist.aliases.map((alias) => alias.normalizedValue));
  for (const [normalizedValue, value] of desiredAliases) {
    if (normalizedValue === normalizedName || existingAliases.has(normalizedValue)) continue;
    if (externallyUsed) {
      throw new Error(`Refusing to alter aliases for an artist used outside draft content: ${desiredName}.`);
    }
    await transaction.artistAlias.create({
      data: { artistId: artist.id, value, normalizedValue },
    });
  }
  return artist;
}

async function ensureMutableSong(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
  artistId: string,
) {
  const include = {
    arrangements: {
      select: {
        status: true,
        revisions: {
          select: {
            publishedAt: true,
            selectable: true,
            syncConfirmedAt: true,
            _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
          },
        },
      },
    },
  } satisfies Prisma.SongInclude;
  const [bySlug, byVideo] = await Promise.all([
    transaction.song.findUnique({ where: { slug: item.catalogue.slug }, include }),
    transaction.song.findUnique({
      where: { youtubeVideoId: item.youtubeVideoId },
      select: { id: true, slug: true },
    }),
  ]);
  if (byVideo && byVideo.id !== bySlug?.id) {
    throw new Error(`YouTube identity is already attached to ${byVideo.slug}.`);
  }
  if (bySlug && bySlug.youtubeVideoId !== item.youtubeVideoId) {
    throw new Error(`Catalogue slug is not owned by this bundle identity: ${item.catalogue.slug}.`);
  }
  if (bySlug?.demo) throw new Error("A production draft import may not replace demo content.");
  if (
    bySlug
    && (
      bySlug.youtubeViewsVerified
      || bySlug.youtubeViewCount !== null
      || bySlug.youtubeViewsUpdatedAt !== null
    )
  ) {
    throw new Error("A live YouTube refresh already advanced this catalogue row; the draft importer will not overwrite it.");
  }
  if (bySlug?.arrangements.some((arrangement) =>
    arrangement.status !== "DRAFT"
    || arrangement.revisions.some(revisionHasExternalState))) {
    throw new Error("Catalogue metadata is already used by published, synchronized, scheduled, packed, or attempted content.");
  }
  const normalizedTitle = normalizeCatalogueText(item.catalogue.title);
  if (!normalizedTitle) throw new Error("Reviewed title has no searchable characters.");
  const data = {
    title: item.catalogue.title,
    normalizedTitle,
    artistId,
    releaseYear: item.catalogue.releaseYear,
    releaseYearEvidenceUrl: item.catalogue.releaseYearEvidenceUrl,
    album: item.catalogue.album,
    externalUrl: `https://www.youtube.com/watch?v=${item.youtubeVideoId}`,
    youtubeVideoId: item.youtubeVideoId,
    youtubeViewCount: null,
    youtubeViewsUpdatedAt: null,
    youtubeViewsVerified: false,
    demo: false,
  };
  return bySlug
    ? transaction.song.update({ where: { id: bySlug.id }, data })
    : transaction.song.create({ data: { slug: item.catalogue.slug, ...data } });
}

async function syncSongCatalogue(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
  songId: string,
): Promise<void> {
  const variants = normalizedUnique([
    item.catalogue.title,
    ...item.catalogue.titleAliases,
  ]);
  await transaction.answerVariant.deleteMany({
    where: { songId, normalizedValue: { notIn: [...variants.keys()] } },
  });
  for (const [normalizedValue, value] of variants) {
    await transaction.answerVariant.upsert({
      where: { songId_normalizedValue: { songId, normalizedValue } },
      create: { songId, value, normalizedValue, kind: "TITLE" },
      update: { value, kind: "TITLE" },
    });
  }

  const genreIds: string[] = [];
  for (const label of item.catalogue.genres) {
    const slug = normalizeCatalogueText(label).replaceAll(" ", "-");
    if (!slug) throw new Error(`Genre has no searchable characters: ${label}.`);
    let genre = await transaction.genre.findUnique({ where: { slug } });
    if (genre && genre.label.normalize("NFKC").trim() !== label.normalize("NFKC").trim()) {
      throw new Error(`Refusing to rename the shared genre ${slug}.`);
    }
    genre ??= await transaction.genre.create({ data: { slug, label } });
    genreIds.push(genre.id);
    await transaction.songGenre.upsert({
      where: { songId_genreId: { songId, genreId: genre.id } },
      create: { songId, genreId: genre.id },
      update: {},
    });
  }
  await transaction.songGenre.deleteMany({
    where: { songId, genreId: { notIn: genreIds } },
  });
}

function desiredRights(item: ProductionDraftBundleItem) {
  const rights = item.rights;
  return {
    status: rights.status,
    sourceUrl: rights.sourceUrl ?? null,
    sourceLabel: rights.sourceLabel ?? null,
    jurisdiction: rights.jurisdiction ?? null,
    creatorOwner: rights.creatorOwner ?? null,
    arranger: rights.arranger ?? null,
    rationale: rights.rationale ?? null,
    licensor: rights.licensor ?? null,
    evidence: rights.evidence ?? null,
    validFrom: rights.validFrom ? new Date(rights.validFrom) : null,
    validUntil: rights.validUntil ? new Date(rights.validUntil) : null,
  };
}

function sameRights(
  existing: Omit<ReturnType<typeof desiredRights>, "status"> & { status: string },
  desired: ReturnType<typeof desiredRights>,
): boolean {
  return Object.entries(desired).every(([key, value]) => {
    const current = existing[key as keyof typeof existing];
    if (current instanceof Date || value instanceof Date) {
      return current instanceof Date
        && value instanceof Date
        && current.toISOString() === value.toISOString();
    }
    return current === value;
  });
}

async function ensureRights(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
  songId: string,
): Promise<void> {
  const desired = desiredRights(item);
  const existing = await transaction.rightsRecord.findUnique({ where: { songId } });
  if (existing) {
    if (!sameRights(existing, desired)) {
      throw new Error("Refusing to replace an existing rights record during draft import.");
    }
    return;
  }
  await transaction.rightsRecord.create({ data: { songId, ...desired } });
}

function publicKey(item: ProductionDraftBundleItem): string {
  return `draft-${item.importKey}`;
}

async function ensureArrangement(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
  songId: string,
) {
  const key = publicKey(item);
  const existing = await transaction.arrangement.findUnique({
    where: { publicKey: key },
    include: {
      revisions: {
        select: {
          publishedAt: true,
          selectable: true,
          syncConfirmedAt: true,
          _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
        },
      },
    },
  });
  if (existing && (existing.songId !== songId || existing.status !== "DRAFT")) {
    throw new Error(`Refusing to replace non-owned or non-draft arrangement ${key}.`);
  }
  if (existing?.revisions.some(revisionHasExternalState)) {
    throw new Error(`Arrangement ${key} has progressed beyond an import-only draft.`);
  }
  return existing
    ? transaction.arrangement.update({
        where: { id: existing.id },
        data: { difficulty: item.catalogue.difficulty },
      })
    : transaction.arrangement.create({
        data: {
          publicKey: key,
          songId,
          status: "DRAFT",
          difficulty: item.catalogue.difficulty,
        },
      });
}

async function ensureMediaAsset(
  transaction: Transaction,
  stem: ProductionDraftBundleItem["arrangement"]["stems"][number],
  asset: ProductionDraftAsset,
) {
  if (
    asset.assetId !== stem.assetId
    || asset.bytes !== stem.bytes
    || asset.sha256 !== stem.sha256
  ) {
    throw new Error(`Quarantine plan no longer matches stem ${stem.slot}.`);
  }
  const metadata = {
    storageKey: asset.storageKey,
    storageKind: "BLOB",
    contentType: stem.contentType,
    bytes: stem.bytes,
    checksumSha256: stem.sha256,
    sampleRate: stem.sampleRate,
    frameCount: stem.frameCount,
    durationMs: stem.durationMs,
    waveformJson: JSON.stringify(stem.waveformPeaks),
    quarantined: true,
  };
  const [byId, byKey] = await Promise.all([
    transaction.mediaAsset.findUnique({ where: { id: stem.assetId } }),
    transaction.mediaAsset.findUnique({ where: { storageKey: asset.storageKey } }),
  ]);
  if ((byId && byId.storageKey !== asset.storageKey) || (byKey && byKey.id !== stem.assetId)) {
    throw new Error(`Media identity collision for ${stem.assetId}.`);
  }
  const existing = byId ?? byKey;
  if (existing) {
    const exact = Object.entries(metadata).every(([key, value]) =>
      existing[key as keyof typeof existing] === value);
    if (!exact) throw new Error(`Immutable quarantine metadata changed for ${stem.assetId}.`);
    return existing;
  }
  return transaction.mediaAsset.create({ data: { id: stem.assetId, ...metadata } });
}

async function upsertRevision(
  transaction: Transaction,
  item: ProductionDraftBundleItem,
  arrangementId: string,
  assets: ProductionDraftAsset[],
): Promise<{ status: "created" | "resumed"; revisionId: string }> {
  // This domain-separated value binds the reviewed catalogue approval and
  // recreation artifact while carrying a publication hold into PostgreSQL.
  // There is deliberately no importer-side
  // clearance path: a later, explicit toolchain review must replace this
  // marker before the ordinary admin publication validator can pass.
  const sourceFingerprint = productionDraftSourceFingerprint({
    artifactFingerprint: item.provenance.artifactFingerprint,
    catalogueApprovalFingerprint: item.catalogueApprovalFingerprint,
  });
  let revision = await transaction.arrangementRevision.findUnique({
    where: { arrangementId_sourceFingerprint: { arrangementId, sourceFingerprint } },
    include: {
      _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
    },
  });
  const status = revision ? "resumed" as const : "created" as const;
  if (revision && revisionHasExternalState(revision)) {
    throw new Error("The matching revision has progressed beyond an import-only draft.");
  }
  if (!revision) {
    const latest = await transaction.arrangementRevision.findFirst({
      where: { arrangementId },
      orderBy: { revisionNumber: "desc" },
      select: { revisionNumber: true },
    });
    revision = await transaction.arrangementRevision.create({
      data: {
        arrangementId,
        revisionNumber: (latest?.revisionNumber ?? 0) + 1,
        durationMs: item.arrangement.durationMs,
        sampleRate: item.arrangement.sampleRate,
        baseScore: productConfig.scoring.base,
        extraStemPenalty: productConfig.scoring.extraStemPenalty,
        wrongGuessPenalty: productConfig.scoring.wrongGuessPenalty,
        defaultHintPenalty: productConfig.scoring.defaultHintPenalty,
        minimumSolvedScore: productConfig.scoring.minimumSolvedScore,
        sourceFingerprint,
        selectable: false,
        syncConfirmedAt: null,
        publishedAt: null,
      },
      include: {
        _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
      },
    });
  } else {
    revision = await transaction.arrangementRevision.update({
      where: { id: revision.id },
      data: {
        durationMs: item.arrangement.durationMs,
        sampleRate: item.arrangement.sampleRate,
        baseScore: productConfig.scoring.base,
        extraStemPenalty: productConfig.scoring.extraStemPenalty,
        wrongGuessPenalty: productConfig.scoring.wrongGuessPenalty,
        defaultHintPenalty: productConfig.scoring.defaultHintPenalty,
        minimumSolvedScore: productConfig.scoring.minimumSolvedScore,
        selectable: false,
        syncConfirmedAt: null,
        publishedAt: null,
      },
      include: {
        _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
      },
    });
  }

  await transaction.stem.deleteMany({
    where: {
      revisionId: revision.id,
      slot: { notIn: item.arrangement.stems.map((stem) => stem.slot) },
    },
  });
  for (const stem of item.arrangement.stems) {
    const asset = assets.find((candidate) => candidate.assetId === stem.assetId);
    if (!asset) throw new Error(`Missing quarantine asset for stem ${stem.slot}.`);
    const media = await ensureMediaAsset(transaction, stem, asset);
    await transaction.stem.upsert({
      where: { revisionId_slot: { revisionId: revision.id, slot: stem.slot } },
      create: {
        revisionId: revision.id,
        mediaAssetId: media.id,
        slot: stem.slot,
        instrument: stem.instrument,
        label: stem.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
      update: {
        mediaAssetId: media.id,
        instrument: stem.instrument,
        label: stem.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
    });
  }

  await transaction.hint.deleteMany({
    where: {
      revisionId: revision.id,
      position: { notIn: item.arrangement.hints.map((hint) => hint.position) },
    },
  });
  for (const hint of item.arrangement.hints) {
    await transaction.hint.upsert({
      where: { revisionId_position: { revisionId: revision.id, position: hint.position } },
      create: { revisionId: revision.id, ...hint },
      update: { type: hint.type, content: hint.content, penalty: hint.penalty },
    });
  }
  return { status, revisionId: revision.id };
}

class PrismaProductionDraftRepository implements ProductionDraftRepository {
  async preflight(): Promise<void> {
    const db = await database();
    const migrations = await db.$queryRawUnsafe<Array<{
      migration_name: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
    }>>(
      `SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" WHERE migration_name = '${PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION}'`,
    );
    assertProductionDraftImportMigration(migrations);
    // Select every table/column and relation-count used by the importer before
    // any Blob upload. A stale generated client or partially applied schema
    // therefore fails while the operation is still read-only.
    await db.$transaction([
      db.artist.findFirst({
        select: { id: true, name: true, normalizedName: true, createdAt: true },
      }),
      db.artistAlias.findFirst({
        select: { id: true, artistId: true, value: true, normalizedValue: true },
      }),
      db.song.findFirst({
        select: {
          id: true,
          slug: true,
          title: true,
          normalizedTitle: true,
          artistId: true,
          releaseYear: true,
          releaseYearEvidenceUrl: true,
          album: true,
          externalUrl: true,
          youtubeVideoId: true,
          youtubeViewCount: true,
          youtubeViewsUpdatedAt: true,
          youtubeViewsVerified: true,
          demo: true,
        },
      }),
      db.answerVariant.findFirst({
        select: { id: true, songId: true, value: true, normalizedValue: true, kind: true },
      }),
      db.genre.findFirst({ select: { id: true, slug: true, label: true } }),
      db.songGenre.findFirst({ select: { songId: true, genreId: true } }),
      db.rightsRecord.findFirst({
        select: {
          id: true,
          songId: true,
          status: true,
          sourceUrl: true,
          sourceLabel: true,
          jurisdiction: true,
          creatorOwner: true,
          arranger: true,
          rationale: true,
          licensor: true,
          evidence: true,
          validFrom: true,
          validUntil: true,
        },
      }),
      db.arrangement.findFirst({
        select: { id: true, publicKey: true, songId: true, status: true, difficulty: true },
      }),
      db.arrangementRevision.findFirst({
        select: {
          id: true,
          arrangementId: true,
          revisionNumber: true,
          durationMs: true,
          sampleRate: true,
          baseScore: true,
          extraStemPenalty: true,
          wrongGuessPenalty: true,
          defaultHintPenalty: true,
          minimumSolvedScore: true,
          sourceFingerprint: true,
          selectable: true,
          syncConfirmedAt: true,
          publishedAt: true,
          _count: { select: { attempts: true, dailyPuzzles: true, packItems: true } },
        },
      }),
      db.mediaAsset.findFirst({
        select: {
          id: true,
          storageKey: true,
          storageKind: true,
          contentType: true,
          bytes: true,
          checksumSha256: true,
          sampleRate: true,
          frameCount: true,
          durationMs: true,
          waveformJson: true,
          quarantined: true,
        },
      }),
      db.stem.findFirst({
        select: {
          id: true,
          revisionId: true,
          mediaAssetId: true,
          slot: true,
          instrument: true,
          label: true,
          trimStartMs: true,
          trimEndMs: true,
        },
      }),
      db.hint.findFirst({
        select: { id: true, revisionId: true, position: true, type: true, content: true, penalty: true },
      }),
    ]);
  }

  async upsertDraftItem(input: {
    bundleId: string;
    manifestFingerprint: string;
    item: ProductionDraftBundleItem;
    assets: ProductionDraftAsset[];
  }): Promise<{ status: "created" | "resumed"; revisionId: string }> {
    const db = await database();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await db.$transaction(async (transaction) => {
          // Only allowlisted bundle fields are consumed below. Raw runner and
          // workstation receipts are deliberately neither uploaded nor persisted.
          const artist = await ensureArtist(transaction, input.item);
          const song = await ensureMutableSong(transaction, input.item, artist.id);
          await syncSongCatalogue(transaction, input.item, song.id);
          await ensureRights(transaction, input.item, song.id);
          const arrangement = await ensureArrangement(transaction, input.item, song.id);
          return upsertRevision(transaction, input.item, arrangement.id, input.assets);
        }, {
          isolationLevel: "Serializable",
          maxWait: 10_000,
          timeout: 60_000,
        });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        const retryable = code === "P2034" || code === "P2002";
        if (!retryable || attempt === 3) throw error;
      }
    }
    throw new Error("Production draft transaction retry budget was exhausted.");
  }
}

export async function createProductionDraftImportRuntime(): Promise<ProductionDraftImportRuntime> {
  return {
    storage: new VercelProductionQuarantineStorage(),
    repository: new PrismaProductionDraftRepository(),
    close: disconnectDatabaseForTests,
  };
}
