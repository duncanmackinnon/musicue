import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Temporal } from "@js-temporal/polyfill";

import { productConfig } from "../src/config/product";
import { normalizeCatalogueText } from "../src/lib/catalog/normalize";
import {
  PRIVATE_AUDIO_GENERATOR_VERSION,
} from "../src/lib/catalog/private-audio-contract";
import {
  buildExactPrivateLibraryReviews,
  isAutomaticExactPrivateLibraryReview,
} from "../src/lib/catalog/private-library-auto-review";
import { privateLibraryIdentitySuggestionsSchema } from "../src/lib/catalog/private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import { privateLibraryMusicBrainzEvidenceSchema } from "../src/lib/catalog/private-library-musicbrainz-evidence";
import { catalogueReviewEvidenceStatus } from "../src/lib/catalog/private-library-review-evidence";
import {
  BULK_PRIVATE_LIBRARY_PACK,
  LEGACY_PRIVATE_LIBRARY_PUBLIC_KEYS,
  bulkPrivateLibraryDatabaseKeys,
  bulkPrivateLibraryRevisionFingerprint,
  genericPrivateLibraryHints,
  isLegacyPrivateLibraryArrangement,
  planBulkPrivateLibrarySeed,
  privateLibraryIgnoreViewThresholdsEnabled,
  type BulkPrivateLibraryExclusion,
  type BulkPrivateLibrarySeedTrack,
} from "../src/lib/catalog/private-library-seed";
import {
  privateLibrarySeparationCheckpointSchema,
  privateLibrarySeparationInputFingerprint,
  type PrivateLibrarySeparationCheckpoint,
  type PrivateLibrarySeparationSettings,
} from "../src/lib/catalog/private-library-separation";
import { reviewedYouTubeCorpusFileSchema } from "../src/lib/catalog/youtube-corpus";
import {
  PRIVATE_AUDIO_DURATION_SECONDS,
  PRIVATE_AUDIO_SAMPLE_RATE,
  SEPARATION_ROLES,
} from "./lib/private-audio-generator";
import { database, disconnectDatabaseForTests } from "../src/lib/server/db-core";
import type { Prisma } from "../src/lib/server/generated/sqlite/client";
import { privateLibraryYouTubeEvidenceSchema } from "../src/lib/server/private-library-youtube-evidence";
import { inspectPcmWav } from "../src/lib/server/wav";

const DEFAULT_INVENTORY_PATH = "var/private-library/inventory.v1.json";
const DEFAULT_YOUTUBE_PATH = "var/private-library/youtube.v1.json";
const DEFAULT_SUGGESTIONS_PATH = "var/private-library/identity-suggestions.v1.json";
const DEFAULT_RELEASE_EVIDENCE_PATH = "var/private-library/release-evidence.v1.json";
const DEFAULT_REVIEW_PATH = "var/private-library/reviewed.v1.json";
const DEFAULT_CHECKPOINT_ROOT = "var/media/private/checkpoints";
const DEFAULT_MEDIA_ROOT = "var/media";

type SeedDatabase = Prisma.TransactionClient;

const normalizedSet = (values: readonly string[]): string[] => [...new Set(
  values.map((value) => normalizeCatalogueText(value)).filter(Boolean),
)].sort((left, right) => left.localeCompare(right));

const displayText = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  return value.normalize("NFKC").trim();
};

export type BulkPrivateLibrarySeedArguments = {
  help: boolean;
  dryRun: boolean;
  requireAtLeastOne: boolean;
  inventoryPath: string;
  youtubePath: string;
  suggestionsPath: string;
  releaseEvidencePath: string;
  reviewPath: string;
  checkpointRoot: string;
  mediaRoot: string;
};

export function parseBulkPrivateLibrarySeedArguments(
  argumentsList: readonly string[],
): BulkPrivateLibrarySeedArguments {
  const parsed: BulkPrivateLibrarySeedArguments = {
    help: false,
    dryRun: false,
    requireAtLeastOne: false,
    inventoryPath: DEFAULT_INVENTORY_PATH,
    youtubePath: DEFAULT_YOUTUBE_PATH,
    suggestionsPath: DEFAULT_SUGGESTIONS_PATH,
    releaseEvidencePath: DEFAULT_RELEASE_EVIDENCE_PATH,
    reviewPath: DEFAULT_REVIEW_PATH,
    checkpointRoot: DEFAULT_CHECKPOINT_ROOT,
    mediaRoot: DEFAULT_MEDIA_ROOT,
  };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    // Tolerate the conventional package-manager argument separator when the
    // CLI is invoked through `pnpm run`.
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }
    if (argument === "--require-at-least-one") {
      parsed.requireAtLeastOne = true;
      continue;
    }
    const fields: Record<string, keyof Pick<
      BulkPrivateLibrarySeedArguments,
      "inventoryPath" | "youtubePath" | "suggestionsPath" | "releaseEvidencePath" | "reviewPath" | "checkpointRoot" | "mediaRoot"
    >> = {
      "--inventory": "inventoryPath",
      "--youtube": "youtubePath",
      "--suggestions": "suggestionsPath",
      "--release-evidence": "releaseEvidencePath",
      "--review": "reviewPath",
      "--checkpoints": "checkpointRoot",
      "--media-root": "mediaRoot",
    };
    const field = fields[argument];
    if (field) {
      const value = argumentsList[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${argument} requires a file path.`);
      }
      parsed[field] = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown bulk private-library seed option: ${argument}`);
  }
  return parsed;
}

function currentSeparationSettings(): PrivateLibrarySeparationSettings {
  const settings = {
    generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
    durationSeconds: PRIVATE_AUDIO_DURATION_SECONDS,
    sampleRate: PRIVATE_AUDIO_SAMPLE_RATE,
    model: process.env.MUSICUE_DEMUCS_MODEL?.trim() || "htdemucs_ft",
    device: process.env.MUSICUE_DEMUCS_DEVICE?.trim() || "auto",
    segmentSeconds: Number(process.env.MUSICUE_DEMUCS_SEGMENT ?? 6),
    overlap: Number(process.env.MUSICUE_DEMUCS_OVERLAP ?? 0.25),
    shifts: Number(process.env.MUSICUE_DEMUCS_SHIFTS ?? 1),
    contextSeconds: Number(process.env.MUSICUE_DEMUCS_CONTEXT ?? 4),
    roles: SEPARATION_ROLES,
  } satisfies PrivateLibrarySeparationSettings;
  if (!Number.isFinite(settings.segmentSeconds) || settings.segmentSeconds <= 0) {
    throw new Error("MUSICUE_DEMUCS_SEGMENT must be a positive number.");
  }
  if (!Number.isFinite(settings.overlap) || settings.overlap < 0 || settings.overlap >= 1) {
    throw new Error("MUSICUE_DEMUCS_OVERLAP must be at least 0 and less than 1.");
  }
  if (!Number.isInteger(settings.shifts) || settings.shifts < 0) {
    throw new Error("MUSICUE_DEMUCS_SHIFTS must be a non-negative integer.");
  }
  if (!Number.isFinite(settings.contextSeconds) || settings.contextSeconds < 0) {
    throw new Error("MUSICUE_DEMUCS_CONTEXT must be non-negative.");
  }
  return settings;
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function jsonFile(filePath: string): Promise<{ bytes: Buffer; value: unknown }> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Required file is missing: ${path.relative(process.cwd(), filePath)}`);
    }
    throw error;
  }
  try {
    return { bytes, value: JSON.parse(bytes.toString("utf8")) as unknown };
  } catch (error) {
    throw new Error(`Invalid JSON in ${path.relative(process.cwd(), filePath)}.`, { cause: error });
  }
}

async function checkpointFiles(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await checkpointFiles(entryPath));
    else if (entry.isFile() && entry.name.toLocaleLowerCase("en-US").endsWith(".json")) {
      files.push(entryPath);
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function localMediaPath(mediaRoot: string, storageKey: string): string {
  const parts = storageKey.replaceAll("\\", "/").split("/");
  if (
    parts.length < 4
    || parts[0] !== "private"
    || parts.some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`Unsafe private media storage key: ${storageKey}`);
  }
  const privateRoot = path.resolve(mediaRoot, "private");
  const resolved = path.resolve(mediaRoot, ...parts);
  if (!resolved.startsWith(`${privateRoot}${path.sep}`)) {
    throw new Error(`Private media storage key escapes the media root: ${storageKey}`);
  }
  return resolved;
}

async function verifyCheckpointAssets(
  checkpoint: PrivateLibrarySeparationCheckpoint,
  mediaRoot: string,
): Promise<void> {
  const seenStorageKeys = new Set<string>();
  for (const stem of checkpoint.arrangement.stems) {
    if (seenStorageKeys.has(stem.storageKey)) {
      throw new Error(`Duplicate stem storage key: ${stem.storageKey}`);
    }
    seenStorageKeys.add(stem.storageKey);
    if (
      stem.storageKey !== `private/${stem.relativePath}`
      || path.posix.basename(stem.storageKey) !== stem.fileName
    ) {
      throw new Error(`Stem path fields disagree: ${stem.storageKey}`);
    }
    const assetPath = localMediaPath(mediaRoot, stem.storageKey);
    const bytes = await readFile(assetPath);
    if (bytes.byteLength !== stem.bytes || bytes.byteLength > productConfig.limits.maxStemBytes) {
      throw new Error(`Stem byte count changed: ${stem.storageKey}`);
    }
    const inspected = inspectPcmWav(bytes);
    if (
      inspected.checksumSha256 !== stem.sha256
      || inspected.sampleRate !== stem.sampleRate
      || inspected.channels !== stem.channels
      || inspected.bitsPerSample !== stem.bitsPerSample
      || inspected.frameCount !== stem.frameCount
      || inspected.durationMs !== Math.round(stem.durationSeconds * 1_000)
    ) {
      throw new Error(`Stem WAV metadata changed: ${stem.storageKey}`);
    }
  }
}

async function readValidCurrentCheckpoints(input: {
  checkpointRoot: string;
  mediaRoot: string;
  inventory: ReturnType<typeof privateLibraryInventorySchema.parse>;
}): Promise<{
  checkpoints: PrivateLibrarySeparationCheckpoint[];
  warnings: string[];
}> {
  const settings = currentSeparationSettings();
  const expectedFingerprints = new Map(input.inventory.entries.map((entry) => [
    entry.youtubeVideoId,
    privateLibrarySeparationInputFingerprint({
      youtubeVideoId: entry.youtubeVideoId,
      sourceSha256: entry.source.sha256,
      excerptStartSeconds: entry.source.excerptStartSeconds,
      settings,
    }),
  ] as const));
  const checkpoints: PrivateLibrarySeparationCheckpoint[] = [];
  const warnings: string[] = [];
  for (const filePath of await checkpointFiles(input.checkpointRoot)) {
    try {
      const checkpoint = privateLibrarySeparationCheckpointSchema.parse(
        (await jsonFile(filePath)).value,
      );
      const expected = expectedFingerprints.get(checkpoint.youtubeVideoId);
      if (!expected || checkpoint.inputFingerprint !== expected) continue;
      await verifyCheckpointAssets(checkpoint, input.mediaRoot);
      checkpoints.push(checkpoint);
    } catch (error) {
      warnings.push(
        `${path.relative(process.cwd(), filePath)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { checkpoints, warnings };
}

async function upsertArtist(db: SeedDatabase, track: BulkPrivateLibrarySeedTrack) {
  const song = track.review.song;
  const normalizedName = normalizeCatalogueText(song.artist);
  if (!normalizedName) throw new Error("Reviewed artist has no searchable characters.");
  const matches = await db.artist.findMany({
    where: { normalizedName },
    orderBy: { createdAt: "asc" },
    take: 2,
  });
  if (matches.length > 1) {
    throw new Error(`Artist identity is ambiguous for ${song.artist}.`);
  }
  const artist = matches[0] ?? await db.artist.create({
    data: { name: song.artist, normalizedName },
  });
  await db.artist.update({ where: { id: artist.id }, data: { name: song.artist } });
  for (const alias of song.artistAliases) {
    const normalizedValue = normalizeCatalogueText(alias);
    if (!normalizedValue || normalizedValue === normalizedName) continue;
    await db.artistAlias.upsert({
      where: { artistId_normalizedValue: { artistId: artist.id, normalizedValue } },
      create: { artistId: artist.id, value: alias, normalizedValue },
      update: { value: alias },
    });
  }
  return artist;
}

/**
 * Song and artist rows are shared by every revision. Once an attempt exists,
 * changing these fields would rewrite that attempt's accepted answer or
 * terminal metadata. Refuse the update; a deliberate data migration is needed
 * for such a correction.
 */
export async function assertAttemptedTrackGameplayUnchanged(
  db: SeedDatabase,
  track: BulkPrivateLibrarySeedTrack,
): Promise<void> {
  const keys = bulkPrivateLibraryDatabaseKeys(track.youtubeVideoId);
  const existing = await db.song.findUnique({
    where: { slug: keys.songSlug },
    include: {
      artist: { include: { aliases: true } },
      answerVariants: true,
      genres: { include: { genre: true } },
      arrangements: {
        where: { publicKey: keys.arrangementPublicKey },
        select: {
          difficulty: true,
          revisions: { select: { _count: { select: { attempts: true } } } },
        },
      },
    },
  });
  if (!existing) return;
  const attemptCount = existing.arrangements.reduce(
    (total, arrangement) => total + arrangement.revisions.reduce(
      (revisionTotal, revision) => revisionTotal + revision._count.attempts,
      0,
    ),
    0,
  );
  if (attemptCount === 0) return;

  const desired = track.review.song;
  const currentArtistAliases = new Set(
    normalizedSet(existing.artist.aliases.map((alias) => alias.value)),
  );
  const desiredArtistAliases = normalizedSet(desired.artistAliases);
  const changed = displayText(existing.title) !== displayText(desired.title)
    || displayText(existing.artist.name) !== displayText(desired.artist)
    || displayText(existing.album) !== displayText(desired.album)
    || existing.releaseYear !== desired.releaseYear
    || normalizedSet(existing.answerVariants.map((variant) => variant.value)).join("\0")
      !== normalizedSet([desired.title, ...desired.titleAliases]).join("\0")
    || desiredArtistAliases.some((alias) => !currentArtistAliases.has(alias))
    || normalizedSet(existing.genres.map((entry) => entry.genre.label)).join("\0")
      !== normalizedSet(desired.genres).join("\0")
    || existing.arrangements.some((arrangement) => arrangement.difficulty !== desired.difficulty);
  if (changed) {
    throw new Error(
      "Reviewed gameplay metadata cannot change after an attempt exists; create an explicit migration instead.",
    );
  }
}

async function upsertSong(
  db: SeedDatabase,
  track: BulkPrivateLibrarySeedTrack,
  artistId: string,
) {
  const song = track.review.song;
  const keys = bulkPrivateLibraryDatabaseKeys(track.youtubeVideoId);
  const normalizedTitle = normalizeCatalogueText(song.title);
  if (!normalizedTitle) throw new Error("Reviewed title has no searchable characters.");
  const [existing, otherVideoRecords] = await Promise.all([
    db.song.findUnique({ where: { slug: keys.songSlug } }),
    db.song.findMany({
      where: { youtubeVideoId: track.youtubeVideoId, slug: { not: keys.songSlug } },
      select: { slug: true },
      take: 1,
    }),
  ]);
  if (otherVideoRecords.length > 0) {
    throw new Error(
      `YouTube video ${track.youtubeVideoId} is already attached to ${otherVideoRecords[0]?.slug}.`,
    );
  }
  if (existing && existing.youtubeVideoId !== track.youtubeVideoId) {
    throw new Error(`Stable song key collision for ${track.youtubeVideoId}.`);
  }
  const record = await db.song.upsert({
    where: { slug: keys.songSlug },
    create: {
      slug: keys.songSlug,
      title: song.title,
      normalizedTitle,
      artistId,
      releaseYear: song.releaseYear,
      releaseYearEvidenceUrl: song.releaseYearEvidenceUrl,
      album: song.album ?? null,
      externalUrl: `https://www.youtube.com/watch?v=${track.youtubeVideoId}`,
      youtubeVideoId: track.youtubeVideoId,
      youtubeViewCount: BigInt(track.youtube.viewCount),
      youtubeViewsUpdatedAt: new Date(track.youtube.fetchedAt),
      youtubeViewsVerified: true,
      demo: false,
    },
    update: {
      title: song.title,
      normalizedTitle,
      artistId,
      releaseYear: song.releaseYear,
      releaseYearEvidenceUrl: song.releaseYearEvidenceUrl,
      album: song.album ?? null,
      externalUrl: `https://www.youtube.com/watch?v=${track.youtubeVideoId}`,
      youtubeVideoId: track.youtubeVideoId,
      youtubeViewCount: BigInt(track.youtube.viewCount),
      youtubeViewsUpdatedAt: new Date(track.youtube.fetchedAt),
      youtubeViewsVerified: true,
      demo: false,
    },
  });

  const variants = new Map(
    [song.title, ...song.titleAliases]
      .map((value) => [normalizeCatalogueText(value), value] as const)
      .filter(([normalizedValue]) => Boolean(normalizedValue)),
  );
  await db.answerVariant.deleteMany({
    where: { songId: record.id, normalizedValue: { notIn: [...variants.keys()] } },
  });
  for (const [normalizedValue, value] of variants) {
    await db.answerVariant.upsert({
      where: { songId_normalizedValue: { songId: record.id, normalizedValue } },
      create: { songId: record.id, value, normalizedValue, kind: "TITLE" },
      update: { value, kind: "TITLE" },
    });
  }

  const genreIds: string[] = [];
  for (const label of song.genres) {
    const slug = normalizeCatalogueText(label).replaceAll(" ", "-");
    if (!slug) throw new Error(`Genre has no searchable characters: ${label}`);
    const genre = await db.genre.upsert({
      where: { slug },
      create: { slug, label },
      update: { label },
    });
    genreIds.push(genre.id);
    await db.songGenre.upsert({
      where: { songId_genreId: { songId: record.id, genreId: genre.id } },
      create: { songId: record.id, genreId: genre.id },
      update: {},
    });
  }
  await db.songGenre.deleteMany({
    where: { songId: record.id, genreId: { notIn: genreIds } },
  });

  const existingRights = await db.rightsRecord.findUnique({ where: { songId: record.id } });
  if (existingRights && existingRights.status !== "INTERNAL_TESTING") {
    throw new Error(`Refusing to replace documented rights for ${song.title}.`);
  }
  const rights = {
    status: "INTERNAL_TESTING",
    sourceUrl: song.releaseYearEvidenceUrl,
    sourceLabel: "Private local personal library",
    arranger: "MusiCue local Demucs source-separation pipeline",
    rationale: "Local-only source-separated recording; no public distribution rights are claimed.",
    evidence: JSON.stringify({
      youtubeVideoId: track.youtubeVideoId,
      approvalFingerprint: track.review.identity.approvalFingerprint,
      reviewedAt: track.review.reviewedAt,
      releaseYearEvidenceUrl: song.releaseYearEvidenceUrl,
      sourceSha256: track.inventory.source.sha256,
      separationInputFingerprint: track.checkpoint.inputFingerprint,
    }),
  };
  await db.rightsRecord.upsert({
    where: { songId: record.id },
    create: { songId: record.id, ...rights },
    update: rights,
  });
  return record;
}

async function immutableMediaAsset(
  db: SeedDatabase,
  stem: BulkPrivateLibrarySeedTrack["checkpoint"]["arrangement"]["stems"][number],
) {
  const existing = await db.mediaAsset.findUnique({ where: { storageKey: stem.storageKey } });
  const metadata = {
    storageKind: "FILESYSTEM",
    contentType: "audio/wav",
    bytes: stem.bytes,
    checksumSha256: stem.sha256,
    sampleRate: stem.sampleRate,
    frameCount: stem.frameCount,
    durationMs: Math.round(stem.durationSeconds * 1_000),
    waveformJson: JSON.stringify(stem.waveformPeaks),
    quarantined: false,
  };
  if (existing) {
    if (existing.quarantined) {
      throw new Error(`Verified stem still points at a quarantined media asset: ${stem.storageKey}`);
    }
    if (
      existing.storageKind !== metadata.storageKind
      || existing.contentType !== metadata.contentType
      || existing.bytes !== metadata.bytes
      || existing.checksumSha256 !== metadata.checksumSha256
      || existing.sampleRate !== metadata.sampleRate
      || existing.frameCount !== metadata.frameCount
      || existing.durationMs !== metadata.durationMs
    ) {
      throw new Error(`Immutable media asset changed: ${stem.storageKey}`);
    }
    return existing;
  }
  return db.mediaAsset.create({ data: { storageKey: stem.storageKey, ...metadata } });
}

async function upsertArrangement(
  db: SeedDatabase,
  track: BulkPrivateLibrarySeedTrack,
  songId: string,
): Promise<string> {
  const keys = bulkPrivateLibraryDatabaseKeys(track.youtubeVideoId);
  const existing = await db.arrangement.findUnique({ where: { publicKey: keys.arrangementPublicKey } });
  if (existing && (existing.status !== "PRIVATE" || existing.songId !== songId)) {
    throw new Error(`Refusing to replace unowned arrangement ${keys.arrangementPublicKey}.`);
  }
  const arrangement = await db.arrangement.upsert({
    where: { publicKey: keys.arrangementPublicKey },
    create: {
      publicKey: keys.arrangementPublicKey,
      songId,
      status: "PRIVATE",
      difficulty: track.review.song.difficulty,
    },
    update: {
      songId,
      status: "PRIVATE",
      difficulty: track.review.song.difficulty,
    },
  });
  const sourceFingerprint = bulkPrivateLibraryRevisionFingerprint(track);
  let revision = await db.arrangementRevision.findUnique({
    where: {
      arrangementId_sourceFingerprint: {
        arrangementId: arrangement.id,
        sourceFingerprint,
      },
    },
  });
  if (!revision) {
    const latest = await db.arrangementRevision.findFirst({
      where: { arrangementId: arrangement.id },
      orderBy: { revisionNumber: "desc" },
      select: { revisionNumber: true },
    });
    revision = await db.arrangementRevision.create({
      data: {
        arrangementId: arrangement.id,
        revisionNumber: (latest?.revisionNumber ?? 0) + 1,
        sourceFingerprint,
        selectable: true,
        durationMs: 24_000,
        sampleRate: 44_100,
        baseScore: productConfig.scoring.base,
        extraStemPenalty: productConfig.scoring.extraStemPenalty,
        wrongGuessPenalty: productConfig.scoring.wrongGuessPenalty,
        defaultHintPenalty: productConfig.scoring.defaultHintPenalty,
        minimumSolvedScore: productConfig.scoring.minimumSolvedScore,
        syncConfirmedAt: null,
        publishedAt: null,
      },
    });
  } else {
    revision = await db.arrangementRevision.update({
      where: { id: revision.id },
      data: {
        selectable: true,
        durationMs: 24_000,
        sampleRate: 44_100,
        baseScore: productConfig.scoring.base,
        extraStemPenalty: productConfig.scoring.extraStemPenalty,
        wrongGuessPenalty: productConfig.scoring.wrongGuessPenalty,
        defaultHintPenalty: productConfig.scoring.defaultHintPenalty,
        minimumSolvedScore: productConfig.scoring.minimumSolvedScore,
        publishedAt: null,
      },
    });
  }
  await db.arrangementRevision.updateMany({
    where: {
      arrangementId: arrangement.id,
      id: { not: revision.id },
      selectable: true,
    },
    data: { selectable: false },
  });

  const currentStems = await db.stem.findMany({
    where: { revisionId: revision.id },
    select: { slot: true, mediaAsset: { select: { storageKey: true } } },
  });
  const expectedStems = track.checkpoint.arrangement.stems;
  const audioWillChange = currentStems.length !== expectedStems.length
    || expectedStems.some((stem) =>
      currentStems.find((current) => current.slot === stem.slot)
        ?.mediaAsset.storageKey !== stem.storageKey);
  if (audioWillChange) {
    const anyAttempts = await db.attempt.count({ where: { revisionId: revision.id } });
    if (anyAttempts > 0) {
      throw new Error("A source-bound revision with attempts cannot change its immutable audio.");
    }
    await db.arrangementRevision.update({
      where: { id: revision.id },
      data: { syncConfirmedAt: null },
    });
  }

  await db.stem.deleteMany({
    where: { revisionId: revision.id, slot: { notIn: expectedStems.map((stem) => stem.slot) } },
  });
  for (const stem of expectedStems) {
    const asset = await immutableMediaAsset(db, stem);
    await db.stem.upsert({
      where: { revisionId_slot: { revisionId: revision.id, slot: stem.slot } },
      create: {
        revisionId: revision.id,
        mediaAssetId: asset.id,
        slot: stem.slot,
        instrument: stem.instrument,
        label: stem.label,
      },
      update: {
        mediaAssetId: asset.id,
        instrument: stem.instrument,
        label: stem.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
    });
  }

  const hints = genericPrivateLibraryHints(track.review.song);
  await db.hint.deleteMany({
    where: { revisionId: revision.id, position: { notIn: hints.map((hint) => hint.position) } },
  });
  for (const hint of hints) {
    await db.hint.upsert({
      where: { revisionId_position: { revisionId: revision.id, position: hint.position } },
      create: { revisionId: revision.id, ...hint },
      update: { type: hint.type, content: hint.content, penalty: hint.penalty },
    });
  }
  return revision.id;
}

export async function retireLegacyPrivateLibrary(
  db: SeedDatabase,
  today: string,
): Promise<{ arrangements: number; dailyPuzzles: number; packs: number }> {
  const candidates = await db.arrangement.findMany({
    where: { publicKey: { in: [...LEGACY_PRIVATE_LIBRARY_PUBLIC_KEYS] } },
    select: {
      id: true,
      publicKey: true,
      revisions: {
        select: {
          id: true,
          stems: { select: { mediaAsset: { select: { storageKey: true } } } },
        },
      },
    },
  });
  const owned = candidates.filter((arrangement) => {
    const storageKeys = arrangement.revisions.flatMap((revision) =>
      revision.stems.map((stem) => stem.mediaAsset.storageKey));
    return isLegacyPrivateLibraryArrangement({
      publicKey: arrangement.publicKey,
      stemStorageKeys: storageKeys,
    });
  });
  const revisionIds = owned.flatMap((arrangement) =>
    arrangement.revisions.map((revision) => revision.id));
  let arrangements = 0;
  let dailyPuzzles = 0;
  if (owned.length > 0) {
    ({ count: arrangements } = await db.arrangement.updateMany({
      where: { id: { in: owned.map((arrangement) => arrangement.id) } },
      data: { status: "DRAFT" },
    }));
  }
  if (revisionIds.length > 0) {
    ({ count: dailyPuzzles } = await db.dailyPuzzle.updateMany({
      where: {
        revisionId: { in: revisionIds },
        dateKey: { gte: today },
        published: true,
      },
      data: { published: false },
    }));
  }

  const legacyPack = await db.pack.findUnique({
    where: { slug: "private-pop-hits" },
    include: {
      items: {
        select: {
          revision: {
            select: { arrangement: { select: { publicKey: true } } },
          },
        },
      },
    },
  });
  const legacyPublicKeys = new Set<string>(LEGACY_PRIVATE_LIBRARY_PUBLIC_KEYS);
  const packOwned = legacyPack
    && legacyPack.title === "Popular Hits"
    && legacyPack.description === "Five locally separated recordings from your private library."
    && legacyPack.items.length > 0
    && legacyPack.items.every((item) =>
      legacyPublicKeys.has(item.revision.arrangement.publicKey));
  const packs = packOwned && legacyPack.published
    ? (await db.pack.updateMany({
        where: { id: legacyPack.id, published: true },
        data: { published: false },
      })).count
    : 0;
  return { arrangements, dailyPuzzles, packs };
}

export async function disableIneligibleBulkPrivateLibrary(
  db: SeedDatabase,
  eligibleRevisionIds: readonly string[],
  today: string,
): Promise<{ revisions: number; dailyPuzzles: number; packs: number }> {
  const candidates = await db.arrangement.findMany({
    where: {
      status: "PRIVATE",
      publicKey: { startsWith: "private-youtube-" },
      song: {
        youtubeVideoId: { not: null },
        rights: { is: { status: "INTERNAL_TESTING" } },
      },
    },
    select: {
      publicKey: true,
      song: { select: { youtubeVideoId: true } },
      revisions: { select: { id: true } },
    },
  });
  const ownedRevisionIds = candidates.flatMap((arrangement) => {
    const videoId = arrangement.song.youtubeVideoId;
    if (!videoId || bulkPrivateLibraryDatabaseKeys(videoId).arrangementPublicKey !== arrangement.publicKey) {
      return [];
    }
    return arrangement.revisions.map((revision) => revision.id);
  });
  const eligible = new Set(eligibleRevisionIds);
  const ineligibleRevisionIds = ownedRevisionIds.filter((id) => !eligible.has(id));
  let revisions = 0;
  let dailyPuzzles = 0;
  if (ineligibleRevisionIds.length > 0) {
    ({ count: revisions } = await db.arrangementRevision.updateMany({
      where: { id: { in: ineligibleRevisionIds }, selectable: true },
      data: { selectable: false },
    }));
    ({ count: dailyPuzzles } = await db.dailyPuzzle.updateMany({
      where: {
        revisionId: { in: ineligibleRevisionIds },
        dateKey: { gte: today },
        published: true,
      },
      data: { published: false },
    }));
  }

  let packs = 0;
  if (eligibleRevisionIds.length === 0) {
    const pack = await db.pack.findUnique({ where: { slug: BULK_PRIVATE_LIBRARY_PACK.slug } });
    const ownedPack = pack
      && pack.title === BULK_PRIVATE_LIBRARY_PACK.title
      && pack.description === BULK_PRIVATE_LIBRARY_PACK.description;
    if (ownedPack && pack.published) {
      packs = (await db.pack.updateMany({
        where: { id: pack.id, published: true },
        data: { published: false },
      })).count;
    }
  }
  return { revisions, dailyPuzzles, packs };
}

function canonicalDate(): string {
  const timeZone = process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone;
  return Temporal.Now.instant().toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

export type BulkPrivateLibraryScheduleRow = {
  id: string;
  dateKey: string;
  puzzleNumber: number;
  revisionId: string;
  published: boolean;
  attemptCount: number;
  ownership: "BULK" | "LEGACY" | "OTHER";
};

export type BulkPrivateLibrarySchedulePlan = {
  updates: Array<{
    id: string;
    revisionId: string;
    published: boolean;
  }>;
  creates: Array<{
    dateKey: string;
    puzzleNumber: number;
    revisionId: string;
    published: true;
  }>;
};

/**
 * Reconciles only schedule rows owned by this seeder. Historical rows and rows
 * with attempts are immutable history. Unpublished, unattempted legacy-v1 rows
 * are safe placeholders: their displaced legacy revisions are rotated into
 * unused managed rows and kept unpublished, so no row or history is deleted.
 */
export function planBulkPrivateLibrarySchedule(input: {
  revisionIds: readonly string[];
  today: string;
  rows: readonly BulkPrivateLibraryScheduleRow[];
}): BulkPrivateLibrarySchedulePlan {
  const eligibleRevisionIds = [...new Set(input.revisionIds)];
  const eligible = new Set(eligibleRevisionIds);
  const managedRows = input.rows
    .filter((row) => row.dateKey >= input.today && row.attemptCount === 0)
    .filter((row) => row.ownership === "BULK"
      || (row.ownership === "LEGACY" && !row.published))
    .sort((left, right) => left.dateKey.localeCompare(right.dateKey)
      || left.puzzleNumber - right.puzzleNumber
      || left.id.localeCompare(right.id));
  const managedIds = new Set(managedRows.map((row) => row.id));
  const preservedRevisionIds = new Set(input.rows
    .filter((row) => !managedIds.has(row.id) && eligible.has(row.revisionId))
    .map((row) => row.revisionId));
  const revisionsToPlace = eligibleRevisionIds.filter(
    (revisionId) => !preservedRevisionIds.has(revisionId),
  );

  // Preserve the managed rows' revision multiset. In the normal migration this
  // is the displaced set of legacy demo revisions, which moves to the tail and
  // remains unpublished while the bulk library fills the earliest dates.
  const remainingCounts = new Map<string, number>();
  for (const row of managedRows) {
    remainingCounts.set(row.revisionId, (remainingCounts.get(row.revisionId) ?? 0) + 1);
  }
  for (const revisionId of revisionsToPlace.slice(0, managedRows.length)) {
    const count = remainingCounts.get(revisionId) ?? 0;
    if (count > 0) remainingCounts.set(revisionId, count - 1);
  }
  const remainderRevisionIds: string[] = [];
  for (const row of managedRows) {
    const count = remainingCounts.get(row.revisionId) ?? 0;
    if (count === 0) continue;
    remainderRevisionIds.push(row.revisionId);
    remainingCounts.set(row.revisionId, count - 1);
  }

  const assignments = [
    ...revisionsToPlace.slice(0, managedRows.length).map((revisionId) => ({
      revisionId,
      published: true,
    } as const)),
    ...remainderRevisionIds.map((revisionId) => ({
      revisionId,
      published: false,
    } as const)),
  ];
  const updates = managedRows.flatMap((row, index) => {
    const assignment = assignments[index];
    if (!assignment) return [];
    if (row.revisionId === assignment.revisionId && row.published === assignment.published) {
      return [];
    }
    return [{ id: row.id, ...assignment }];
  });

  const occupiedDates = new Set(input.rows.map((row) => row.dateKey));
  let candidateDate = Temporal.PlainDate.from(input.today);
  let nextPuzzleNumber = input.rows.reduce(
    (maximum, row) => Math.max(maximum, row.puzzleNumber),
    0,
  );
  const creates: BulkPrivateLibrarySchedulePlan["creates"] = [];
  for (const revisionId of revisionsToPlace.slice(managedRows.length)) {
    while (occupiedDates.has(candidateDate.toString())) {
      candidateDate = candidateDate.add({ days: 1 });
    }
    const dateKey = candidateDate.toString();
    nextPuzzleNumber += 1;
    creates.push({ dateKey, puzzleNumber: nextPuzzleNumber, revisionId, published: true });
    occupiedDates.add(dateKey);
    candidateDate = candidateDate.add({ days: 1 });
  }
  return { updates, creates };
}

export async function reconcilePackAndSchedule(
  db: SeedDatabase,
  revisionIds: readonly string[],
  today: string,
): Promise<{ scheduled: number }> {
  const existingPack = await db.pack.findUnique({ where: { slug: BULK_PRIVATE_LIBRARY_PACK.slug } });
  if (
    existingPack
    && (
      existingPack.title !== BULK_PRIVATE_LIBRARY_PACK.title
      || existingPack.description !== BULK_PRIVATE_LIBRARY_PACK.description
    )
  ) {
    throw new Error(`Refusing to replace unowned pack ${BULK_PRIVATE_LIBRARY_PACK.slug}.`);
  }
  const pack = await db.pack.upsert({
    where: { slug: BULK_PRIVATE_LIBRARY_PACK.slug },
    create: { ...BULK_PRIVATE_LIBRARY_PACK, published: true },
    update: { ...BULK_PRIVATE_LIBRARY_PACK, published: true },
  });
  await db.packItem.deleteMany({ where: { packId: pack.id } });
  for (const [position, revisionId] of revisionIds.entries()) {
    await db.packItem.create({ data: { packId: pack.id, revisionId, position } });
  }

  const scheduleRows = await db.dailyPuzzle.findMany({
    select: {
      id: true,
      dateKey: true,
      puzzleNumber: true,
      revisionId: true,
      published: true,
      _count: { select: { attempts: true } },
      revision: {
        select: {
          arrangement: { select: { publicKey: true } },
          stems: { select: { mediaAsset: { select: { storageKey: true } } } },
        },
      },
    },
  });
  const eligible = new Set(revisionIds);
  const rows: BulkPrivateLibraryScheduleRow[] = scheduleRows.map((row) => {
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
      ownership: eligible.has(row.revisionId) ? "BULK" : legacy ? "LEGACY" : "OTHER",
    };
  });
  const plan = planBulkPrivateLibrarySchedule({ revisionIds, today, rows });
  for (const update of plan.updates) {
    await db.dailyPuzzle.update({
      where: { id: update.id },
      data: { revisionId: update.revisionId, published: update.published },
    });
  }
  for (const create of plan.creates) {
    await db.dailyPuzzle.create({ data: create });
  }
  return { scheduled: plan.updates.length + plan.creates.length };
}

function exclusionSummary(exclusions: readonly BulkPrivateLibraryExclusion[]): string[] {
  const counts = new Map<string, number>();
  for (const exclusion of exclusions) {
    counts.set(exclusion.reason, (counts.get(exclusion.reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => `${reason}: ${count}`);
}

export async function seedBulkPrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseBulkPrivateLibrarySeedArguments(argumentsList);
  if (arguments_.help) {
    process.stdout.write(`Usage: pnpm library:seed [options]\n\nSeeds only review-approved, current and fully separated tracks into the private\nlocal catalogue. Popularity remains required unless the strict local-owner\noverride is active. Automatic and manual approvals are revalidated against the\ncurrent Apple/MusicBrainz evidence. Missing or ineligible tracks are summarized\nand skipped. The command never enables PRIVATE_LIBRARY_MODE.\n\nOptions:\n  --inventory <path>          Inventory JSON (default ${DEFAULT_INVENTORY_PATH})\n  --youtube <path>            Current YouTube evidence (default ${DEFAULT_YOUTUBE_PATH})\n  --suggestions <path>        Apple suggestions (default ${DEFAULT_SUGGESTIONS_PATH})\n  --release-evidence <path>   MusicBrainz evidence (default ${DEFAULT_RELEASE_EVIDENCE_PATH})\n  --review <path>             Reviewed identities (default ${DEFAULT_REVIEW_PATH})\n  --checkpoints <path>        Separation checkpoint directory (default ${DEFAULT_CHECKPOINT_ROOT})\n  --media-root <path>         Media storage root (default ${DEFAULT_MEDIA_ROOT})\n  --dry-run                   Verify the exact seed intersection without changing the database\n  --require-at-least-one      Fail unless at least one eligible track can be seeded\n  --help                      Show this help\n`);
    return;
  }
  const ignoreViewThresholds = privateLibraryIgnoreViewThresholdsEnabled(process.env);
  if (
    process.env.PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS === "true"
    && !ignoreViewThresholds
  ) {
    throw new Error(
      "PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS is allowed only with PRIVATE_LIBRARY_MODE=true in a non-production loopback SQLite/filesystem process.",
    );
  }
  if (!arguments_.dryRun && (
    process.env.DATABASE_KIND !== "sqlite"
    || process.env.MEDIA_STORAGE !== "filesystem"
    || process.env.VERCEL !== undefined
    || process.env.NODE_ENV === "production"
  )) {
    throw new Error(
      "Bulk private-library seeding is limited to a non-production SQLite/filesystem process.",
    );
  }

  const inventoryPath = path.resolve(arguments_.inventoryPath);
  const youtubePath = path.resolve(arguments_.youtubePath);
  const suggestionsPath = path.resolve(arguments_.suggestionsPath);
  const releaseEvidencePath = path.resolve(arguments_.releaseEvidencePath);
  const reviewPath = path.resolve(arguments_.reviewPath);
  const checkpointRoot = path.resolve(arguments_.checkpointRoot);
  const mediaRoot = path.resolve(arguments_.mediaRoot);
  const [inventoryFile, youtubeFile, suggestionsFile, releaseEvidenceFile, reviewFile] = await Promise.all([
    jsonFile(inventoryPath),
    jsonFile(youtubePath),
    jsonFile(suggestionsPath),
    jsonFile(releaseEvidencePath),
    jsonFile(reviewPath),
  ]);
  const inventory = privateLibraryInventorySchema.parse(inventoryFile.value);
  const youtubeEvidence = privateLibraryYouTubeEvidenceSchema.parse(youtubeFile.value);
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(suggestionsFile.value);
  const releaseEvidence = privateLibraryMusicBrainzEvidenceSchema.parse(releaseEvidenceFile.value);
  const reviewed = reviewedYouTubeCorpusFileSchema.parse(reviewFile.value);
  const inventorySha256 = createHash("sha256").update(inventoryFile.bytes).digest("hex");
  const youtubeEvidenceSha256 = createHash("sha256").update(youtubeFile.bytes).digest("hex");
  const suggestionsSha256 = createHash("sha256").update(suggestionsFile.bytes).digest("hex");
  if (
    youtubeEvidence.inventorySha256 !== inventorySha256
    || youtubeEvidence.sourceRoot !== inventory.sourceRoot
  ) {
    throw new Error(
      "YouTube evidence was hydrated from a different inventory; run pnpm library:hydrate again.",
    );
  }
  if (
    suggestions.inventorySha256 !== inventorySha256
    || suggestions.youtubeEvidenceSha256 !== youtubeEvidenceSha256
    || releaseEvidence.inventorySha256 !== inventorySha256
    || releaseEvidence.youtubeEvidenceSha256 !== youtubeEvidenceSha256
    || releaseEvidence.identitySuggestionsSha256 !== suggestionsSha256
  ) {
    throw new Error(
      "Catalogue approvals are not bound to the current Apple/MusicBrainz evidence; regenerate the metadata evidence.",
    );
  }
  const automaticReviews = buildExactPrivateLibraryReviews({
    suggestions,
    identitySuggestionsSha256: suggestionsSha256,
    youtubeEvidence,
    youtubeEvidenceSha256,
    musicBrainzEvidence: releaseEvidence,
    existing: reviewedYouTubeCorpusFileSchema.parse({ schemaVersion: 1, records: [] }),
  });
  const rebuiltAutomaticById = new Map(
    automaticReviews.reviewed.records.map((record) => [record.identity.videoId, record] as const),
  );
  const suggestionsById = new Map(
    suggestions.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const releaseEvidenceById = new Map(
    releaseEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const checkpointResult = await readValidCurrentCheckpoints({
    checkpointRoot,
    mediaRoot,
    inventory,
  });
  const plan = planBulkPrivateLibrarySeed({
    inventory,
    youtubeEvidence,
    reviewed,
    validCheckpoints: checkpointResult.checkpoints,
    ignoreViewThresholds,
    catalogueReviewIsCurrent: (review, inventoryEntry) => catalogueReviewEvidenceStatus({
      review,
      inventoryEntry,
      suggestionEntry: suggestionsById.get(review.identity.videoId),
      releaseEvidenceEntry: releaseEvidenceById.get(review.identity.videoId),
      rebuiltAutomaticReview: isAutomaticExactPrivateLibraryReview(review)
        ? rebuiltAutomaticById.get(review.identity.videoId)
        : undefined,
    }).current,
  });

  const exclusions = [...plan.exclusions];
  const sourceVerifiedTracks: BulkPrivateLibrarySeedTrack[] = [];
  const sourceRoot = path.resolve(process.cwd(), ...inventory.sourceRoot.split("/"));
  for (const track of plan.tracks) {
    const sourcePath = path.resolve(sourceRoot, ...track.inventory.source.relativePath.split("/"));
    if (!sourcePath.startsWith(`${sourceRoot}${path.sep}`)) {
      exclusions.push({ youtubeVideoId: track.youtubeVideoId, reason: "SOURCE_FILE_CHANGED" });
      continue;
    }
    try {
      const [sourceStats, sourceHash] = await Promise.all([
        stat(sourcePath),
        sha256File(sourcePath),
      ]);
      if (
        sourceStats.size !== track.inventory.source.bytes
        || sourceHash !== track.inventory.source.sha256
      ) {
        exclusions.push({ youtubeVideoId: track.youtubeVideoId, reason: "SOURCE_FILE_CHANGED" });
        continue;
      }
      sourceVerifiedTracks.push(track);
    } catch {
      exclusions.push({ youtubeVideoId: track.youtubeVideoId, reason: "SOURCE_FILE_CHANGED" });
    }
  }

  process.stdout.write(
    `Verified seed intersection: ${sourceVerifiedTracks.length} eligible, ${exclusions.length} skipped.\n`,
  );
  if (ignoreViewThresholds) {
    process.stdout.write(
      "Local private-library view thresholds are explicitly waived; identity, availability, release evidence, source, and checkpoint checks remain enforced.\n",
    );
  }
  for (const line of exclusionSummary(exclusions)) process.stdout.write(`  ${line}\n`);
  if (checkpointResult.warnings.length > 0) {
    process.stdout.write(
      `${checkpointResult.warnings.length} invalid checkpoint file${checkpointResult.warnings.length === 1 ? " was" : "s were"} ignored.\n`,
    );
    for (const warning of checkpointResult.warnings.slice(0, 10)) {
      process.stdout.write(`  ${warning}\n`);
    }
  }
  if (arguments_.dryRun) {
    if (arguments_.requireAtLeastOne && sourceVerifiedTracks.length === 0) {
      throw new Error("No eligible private tracks passed the exact seed intersection.");
    }
    return;
  }

  const db = await database();
  const revisionIds: string[] = [];
  for (const track of sourceVerifiedTracks) {
    try {
      const revisionId = await db.$transaction(async (transaction) => {
        await assertAttemptedTrackGameplayUnchanged(transaction, track);
        const artist = await upsertArtist(transaction, track);
        const song = await upsertSong(transaction, track, artist.id);
        return upsertArrangement(transaction, track, song.id);
      }, { timeout: 30_000 });
      revisionIds.push(revisionId);
    } catch (error) {
      exclusions.push({ youtubeVideoId: track.youtubeVideoId, reason: "DATABASE_ERROR" });
      process.stderr.write(
        `${track.youtubeVideoId} skipped: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }

  const today = canonicalDate();
  const reconciliation = await db.$transaction(async (transaction) => {
    const disabled = await disableIneligibleBulkPrivateLibrary(transaction, revisionIds, today);
    const retired = await retireLegacyPrivateLibrary(transaction, today);
    const schedule = revisionIds.length > 0
      ? await reconcilePackAndSchedule(transaction, revisionIds, today)
      : { scheduled: 0 };
    return { disabled, retired, schedule };
  }, { timeout: 30_000 });
  if (revisionIds.length === 0) {
    process.stdout.write(
      `No tracks were seeded; disabled ${reconciliation.disabled.revisions} stale private revision(s), `
        + `${reconciliation.disabled.dailyPuzzles} current/future date(s), and `
        + `${reconciliation.disabled.packs} private pack. PRIVATE_LIBRARY_MODE was not changed.\n`,
    );
    if (arguments_.requireAtLeastOne) {
      throw new Error("No eligible private tracks were seeded.");
    }
    return;
  }
  process.stdout.write(
    `Seeded ${revisionIds.length} private track${revisionIds.length === 1 ? "" : "s"}; `
      + `scheduled ${reconciliation.schedule.scheduled}; retired `
      + `${reconciliation.retired.arrangements} legacy arrangement${reconciliation.retired.arrangements === 1 ? "" : "s"}, `
      + `${reconciliation.retired.dailyPuzzles} current/future legacy date${reconciliation.retired.dailyPuzzles === 1 ? "" : "s"}, `
      + `and ${reconciliation.retired.packs} legacy pack; disabled `
      + `${reconciliation.disabled.revisions} ineligible prior revision${reconciliation.disabled.revisions === 1 ? "" : "s"}.\n`,
  );
  if (exclusions.some((exclusion) => exclusion.reason === "DATABASE_ERROR")) {
    process.stdout.write("Some eligible tracks failed their isolated database transaction; rerun to retry them.\n");
  }
  process.stdout.write(
    "PRIVATE_LIBRARY_MODE was not changed. Enable it only after this successful summary.\n",
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  seedBulkPrivateLibraryFromCli()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabaseForTests();
    });
}
