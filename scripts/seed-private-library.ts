import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";

import { productConfig } from "../src/config/product";
import { PRIVATE_LIBRARY_SONGS } from "../src/data/private-library";
import {
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
} from "../src/lib/catalog/private-audio-contract";
import { meetsPopularityPublicationPolicy } from "../src/lib/catalog/popularity-policy";
import { normalizeCatalogueText } from "../src/lib/catalog/normalize";
import { youtubeVideoMatchesSong } from "../src/lib/catalog/youtube-association";
import {
  fetchYouTubeVideoStatistics,
  type YouTubeVideoStatistics,
} from "../src/lib/server/youtube";
import {
  database,
  disconnectDatabaseForTests,
} from "../src/lib/server/db-core";
import type { Prisma } from "../src/lib/server/generated/sqlite/client";
import { privateLibraryModeEnabled } from "../src/lib/server/publication-access";
import { inspectPcmWav } from "../src/lib/server/wav";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);

const manifestStemSchema = z.object({
  slot: z.number().int().min(1).max(productConfig.limits.maxStems),
  instrument: z.string().min(1),
  label: z.string().min(1),
  relativePath: z.string().min(1),
  storageKey: z.string().min(1),
  sha256: sha256Schema,
  bytes: z.number().int().positive().max(productConfig.limits.maxStemBytes),
  sampleRate: z.literal(44_100),
  channels: z.literal(2),
  bitsPerSample: z.literal(24),
  frameCount: z.number().int().positive(),
  durationSeconds: z.number().positive(),
  waveformPeaks: z.array(z.number().min(0).max(1)).min(1),
}).passthrough();

const privateAudioManifestSchema = z.object({
  generator: z.literal(PRIVATE_AUDIO_GENERATOR),
  generatorVersion: z.literal(PRIVATE_AUDIO_GENERATOR_VERSION),
  provenance: z.object({
    visibility: z.literal("PRIVATE_PERSONAL_LIBRARY"),
    sourceAudioUsed: z.literal(true),
    separatedSourceAudio: z.literal(true),
  }).passthrough(),
  format: z.object({
    codec: z.literal("PCM"),
    sampleRate: z.literal(44_100),
    channels: z.literal(2),
    bitsPerSample: z.literal(24),
    frameCount: z.literal(44_100 * 24),
    durationSeconds: z.literal(24),
  }).passthrough(),
  arrangements: z.array(z.object({
    slug: z.string().min(1),
    source: z.object({
      sha256: sha256Schema,
      excerptStartSeconds: z.number().finite().min(0),
      excerptDurationSeconds: z.literal(24),
    }).passthrough(),
    separation: z.object({
      engine: z.enum(["demucs", "external"]),
      version: z.string().min(1),
      model: z.string().min(1),
      device: z.string().min(1),
    }).passthrough(),
    reconstruction: z.object({
      correlation: z.number().finite().min(0.85).max(1.000_001),
      relativeErrorDb: z.number().finite(),
    }),
    stems: z.array(manifestStemSchema)
      .min(productConfig.limits.minStems)
      .max(productConfig.limits.maxStems),
  }).passthrough()).length(PRIVATE_LIBRARY_SONGS.length),
}).passthrough();

type PrivateAudioManifest = z.infer<typeof privateAudioManifestSchema>;
type SeedDatabase = Prisma.TransactionClient;
const PRIVATE_LIBRARY_REVISION_NUMBER = 1;

function mediaRoot(): string {
  const configured = (process.env.MEDIA_ROOT ?? "var/media")
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "");
  if (
    !configured
    || configured.split("/").some((part) => !part || part === "." || part === "..")
    || path.isAbsolute(configured)
  ) {
    throw new Error("MEDIA_ROOT must be a project-relative path without parent traversal");
  }
  return path.resolve(process.cwd(), configured);
}

function localMediaPath(root: string, storageKey: string): string {
  const parts = storageKey.replaceAll("\\", "/").split("/");
  if (
    parts.length < 3
    || parts[0] !== "private"
    || parts.some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`Invalid private media storage key: ${storageKey}`);
  }
  const resolved = path.resolve(root, ...parts);
  const expectedPrefix = `${root}${path.sep}`;
  if (!resolved.startsWith(expectedPrefix)) {
    throw new Error(`Private media path escapes MEDIA_ROOT: ${storageKey}`);
  }
  return resolved;
}

function currentScheduleDate(): Temporal.PlainDate {
  const timeZone = process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone;
  return Temporal.Now.instant().toZonedDateTimeISO(timeZone).toPlainDate();
}

async function readAndValidateManifest(root: string): Promise<PrivateAudioManifest> {
  const manifestPath = path.join(root, "private", "manifest.json");
  let source: string;
  try {
    source = await readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Private audio manifest is missing; run pnpm audio:generate:private first.");
    }
    throw error;
  }
  const raw = JSON.parse(source) as unknown;
  const manifest = privateAudioManifestSchema.parse(raw);
  const expectedSlugs = new Set(PRIVATE_LIBRARY_SONGS.map((song) => song.slug));
  const actualSlugs = new Set(manifest.arrangements.map((arrangement) => arrangement.slug));
  if (actualSlugs.size !== manifest.arrangements.length) {
    throw new Error("Private audio manifest contains duplicate arrangement slugs");
  }
  for (const slug of expectedSlugs) {
    if (!actualSlugs.has(slug)) throw new Error(`Private audio manifest is missing ${slug}`);
  }

  for (const song of PRIVATE_LIBRARY_SONGS) {
    const arrangement = manifest.arrangements.find((candidate) => candidate.slug === song.slug);
    if (!arrangement) throw new Error(`Private audio manifest is missing ${song.slug}`);
    const ordered = [...arrangement.stems].sort((left, right) => left.slot - right.slot);
    if (ordered.length !== song.stems.length) {
      throw new Error(`Private audio manifest has the wrong stem count for ${song.slug}`);
    }
    const durations: number[] = [];
    for (const [index, stem] of ordered.entries()) {
      const expected = song.stems[index];
      if (
        !expected
        || stem.slot !== index + 1
        || stem.slot !== expected.slot
        || stem.instrument !== expected.instrument
        || stem.label !== expected.label
        || path.posix.basename(stem.relativePath) !== path.posix.basename(stem.storageKey)
        || !stem.storageKey.startsWith(`private/v${manifest.generatorVersion}/${song.slug}/`)
        || !stem.relativePath.startsWith(`v${manifest.generatorVersion}/${song.slug}/`)
        || stem.storageKey !== `private/${stem.relativePath}`
      ) {
        throw new Error(`Private audio manifest stem ${index + 1} does not match ${song.slug}`);
      }
      const bytes = await readFile(localMediaPath(root, stem.storageKey));
      const inspected = inspectPcmWav(bytes);
      if (
        inspected.checksumSha256 !== stem.sha256
        || inspected.bytes !== stem.bytes
        || inspected.sampleRate !== stem.sampleRate
        || inspected.channels !== stem.channels
        || inspected.bitsPerSample !== stem.bitsPerSample
        || inspected.frameCount !== stem.frameCount
        || inspected.durationMs !== 24_000
      ) {
        throw new Error(`Separated WAV metadata does not match ${stem.storageKey}`);
      }
      durations.push(inspected.durationMs);
    }
    if (Math.max(...durations) - Math.min(...durations) > productConfig.limits.stemDurationToleranceMs) {
      throw new Error(`Separated stems are not aligned for ${song.slug}`);
    }
  }
  return manifest;
}

async function verifyOfficialVideos(apiKey: string): Promise<Map<string, YouTubeVideoStatistics>> {
  const verified = await Promise.all(PRIVATE_LIBRARY_SONGS.map(async (song) => {
    const metadata = await fetchYouTubeVideoStatistics(song.youtubeVideoId, { apiKey });
    const associated = youtubeVideoMatchesSong({
      songTitles: [song.title, ...song.aliases],
      artistNames: [song.artist, ...song.artistAliases],
      videoTitle: metadata.videoTitle,
      channelTitle: metadata.channelTitle,
    });
    if (!associated) {
      throw new Error(`Official YouTube metadata does not match ${song.title} by ${song.artist}`);
    }
    if (!meetsPopularityPublicationPolicy({
      releaseYear: song.releaseYear,
      videoViews: metadata.viewCount,
    })) {
      throw new Error(`${song.title} no longer meets the configured popularity threshold`);
    }
    return [song.slug, metadata] as const;
  }));
  return new Map(verified);
}

async function upsertArtist(
  db: SeedDatabase,
  song: (typeof PRIVATE_LIBRARY_SONGS)[number],
) {
  const normalizedName = normalizeCatalogueText(song.artist);
  const artist = await db.artist.findFirst({ where: { normalizedName } })
    ?? await db.artist.create({ data: { name: song.artist, normalizedName } });
  if (normalizeCatalogueText(artist.name) !== normalizedName) {
    throw new Error(`Artist identity conflict for ${song.artist}`);
  }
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

async function upsertSong(
  db: SeedDatabase,
  song: (typeof PRIVATE_LIBRARY_SONGS)[number],
  artistId: string,
  video: YouTubeVideoStatistics,
) {
  const existing = await db.song.findUnique({
    where: { slug: song.slug },
    select: { id: true, normalizedTitle: true, artistId: true },
  });
  if (
    existing
    && (
      existing.normalizedTitle !== normalizeCatalogueText(song.title)
      || existing.artistId !== artistId
    )
  ) {
    throw new Error(`Catalogue slug ${song.slug} already belongs to another song`);
  }
  const record = await db.song.upsert({
    where: { slug: song.slug },
    create: {
      slug: song.slug,
      title: song.title,
      normalizedTitle: normalizeCatalogueText(song.title),
      artistId,
      releaseYear: song.releaseYear,
      album: song.album,
      externalUrl: song.officialVideoUrl,
      youtubeVideoId: song.youtubeVideoId,
      youtubeViewCount: video.viewCount,
      youtubeViewsUpdatedAt: video.fetchedAt,
      youtubeViewsVerified: true,
      demo: false,
    },
    update: {
      title: song.title,
      normalizedTitle: normalizeCatalogueText(song.title),
      artistId,
      releaseYear: song.releaseYear,
      album: song.album,
      externalUrl: song.officialVideoUrl,
      youtubeVideoId: song.youtubeVideoId,
      youtubeViewCount: video.viewCount,
      youtubeViewsUpdatedAt: video.fetchedAt,
      youtubeViewsVerified: true,
      demo: false,
    },
  });

  const variants = [...new Map([song.title, ...song.aliases]
    .map((value) => [normalizeCatalogueText(value), value] as const))];
  for (const [normalizedValue, value] of variants) {
    if (!normalizedValue) continue;
    await db.answerVariant.upsert({
      where: { songId_normalizedValue: { songId: record.id, normalizedValue } },
      create: { songId: record.id, value, normalizedValue, kind: "TITLE" },
      update: { value, kind: "TITLE" },
    });
  }

  const genreIds: string[] = [];
  for (const label of song.genres) {
    const slug = normalizeCatalogueText(label).replaceAll(" ", "-");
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
    throw new Error(`Refusing to replace documented rights for ${song.title}`);
  }
  await db.rightsRecord.upsert({
    where: { songId: record.id },
    create: {
      songId: record.id,
      status: "INTERNAL_TESTING",
      sourceLabel: "Private local personal library",
      arranger: "MusiCue local source-separation pipeline",
      rationale: "Local-only source-separated recording; not cleared or marked for public distribution.",
    },
    update: {
      status: "INTERNAL_TESTING",
      sourceLabel: "Private local personal library",
      arranger: "MusiCue local source-separation pipeline",
      rationale: "Local-only source-separated recording; not cleared or marked for public distribution.",
    },
  });
  return record;
}

async function upsertArrangement(
  db: SeedDatabase,
  manifest: PrivateAudioManifest,
  song: (typeof PRIVATE_LIBRARY_SONGS)[number],
  songId: string,
): Promise<string> {
  const manifestArrangement = manifest.arrangements.find((candidate) => candidate.slug === song.slug);
  if (!manifestArrangement) throw new Error(`Private audio manifest is missing ${song.slug}`);
  const publicKey = `private-${song.slug}`;
  const existing = await db.arrangement.findUnique({ where: { publicKey } });
  if (existing && (existing.status !== "PRIVATE" || existing.songId !== songId)) {
    throw new Error(`Refusing to replace an arrangement not owned by the private seed: ${publicKey}`);
  }
  const arrangement = await db.arrangement.upsert({
    where: { publicKey },
    create: { publicKey, songId, status: "PRIVATE", difficulty: song.difficulty },
    update: { songId, status: "PRIVATE", difficulty: song.difficulty },
  });
  const revision = await db.arrangementRevision.upsert({
    where: {
      arrangementId_revisionNumber: {
        arrangementId: arrangement.id,
        revisionNumber: PRIVATE_LIBRARY_REVISION_NUMBER,
      },
    },
    create: {
      arrangementId: arrangement.id,
      revisionNumber: PRIVATE_LIBRARY_REVISION_NUMBER,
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
    update: {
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

  const currentStemAssets = await db.stem.findMany({
    where: { revisionId: revision.id },
    select: {
      slot: true,
      mediaAsset: { select: { storageKey: true } },
    },
  });
  const audioWillChange = currentStemAssets.length !== manifestArrangement.stems.length
    || manifestArrangement.stems.some((stem) =>
      currentStemAssets.find((current) => current.slot === stem.slot)
        ?.mediaAsset.storageKey !== stem.storageKey);
  if (audioWillChange) {
    const activeAttempts = await db.attempt.count({
      where: { revisionId: revision.id, status: "ACTIVE" },
    });
    if (activeAttempts > 0) {
      throw new Error(
        `Cannot replace ${song.title} audio while ${activeAttempts} active attempt${activeAttempts === 1 ? "" : "s"} use its private revision. Finish those attempts and seed again.`,
      );
    }
  }

  const expectedSlots = song.stems.map((stem) => stem.slot);
  await db.stem.deleteMany({
    where: { revisionId: revision.id, slot: { notIn: expectedSlots } },
  });
  for (const definition of song.stems) {
    const stem = manifestArrangement.stems.find((candidate) => candidate.slot === definition.slot);
    if (!stem) throw new Error(`Missing separated stem ${definition.slot} for ${song.slug}`);
    const asset = await db.mediaAsset.upsert({
      where: { storageKey: stem.storageKey },
      create: {
        storageKey: stem.storageKey,
        storageKind: "FILESYSTEM",
        contentType: "audio/wav",
        bytes: stem.bytes,
        checksumSha256: stem.sha256,
        sampleRate: stem.sampleRate,
        frameCount: stem.frameCount,
        durationMs: Math.round(stem.durationSeconds * 1_000),
        waveformJson: JSON.stringify(stem.waveformPeaks),
        quarantined: false,
      },
      update: {
        storageKind: "FILESYSTEM",
        contentType: "audio/wav",
        bytes: stem.bytes,
        checksumSha256: stem.sha256,
        sampleRate: stem.sampleRate,
        frameCount: stem.frameCount,
        durationMs: Math.round(stem.durationSeconds * 1_000),
        waveformJson: JSON.stringify(stem.waveformPeaks),
        quarantined: false,
      },
    });
    await db.stem.upsert({
      where: { revisionId_slot: { revisionId: revision.id, slot: definition.slot } },
      create: {
        revisionId: revision.id,
        mediaAssetId: asset.id,
        slot: definition.slot,
        instrument: definition.instrument,
        label: definition.label,
      },
      update: {
        mediaAssetId: asset.id,
        instrument: definition.instrument,
        label: definition.label,
        trimStartMs: 0,
        trimEndMs: null,
      },
    });
  }

  const expectedHintPositions = song.hints.map((_, index) => index + 1);
  await db.hint.deleteMany({
    where: { revisionId: revision.id, position: { notIn: expectedHintPositions } },
  });
  for (const [index, hint] of song.hints.entries()) {
    const position = index + 1;
    await db.hint.upsert({
      where: { revisionId_position: { revisionId: revision.id, position } },
      create: {
        revisionId: revision.id,
        position,
        type: hint.type,
        content: hint.content,
        penalty: hint.penalty,
      },
      update: {
        type: hint.type,
        content: hint.content,
        penalty: hint.penalty,
      },
    });
  }
  return revision.id;
}

async function upsertPackAndSchedule(db: SeedDatabase, revisionIds: string[]): Promise<void> {
  const packTitle = "Popular Hits";
  const packDescription = "Five locally separated recordings from your private library.";
  const existingPack = await db.pack.findUnique({ where: { slug: "private-pop-hits" } });
  if (
    existingPack
    && (existingPack.title !== packTitle || existingPack.description !== packDescription)
  ) {
    throw new Error("Refusing to replace a pack not owned by the private seed: private-pop-hits");
  }
  const pack = await db.pack.upsert({
    where: { slug: "private-pop-hits" },
    create: {
      slug: "private-pop-hits",
      title: packTitle,
      description: packDescription,
      published: true,
    },
    update: {
      title: packTitle,
      description: packDescription,
      published: true,
    },
  });
  await db.packItem.deleteMany({ where: { packId: pack.id } });
  for (const [position, revisionId] of revisionIds.entries()) {
    await db.packItem.create({ data: { packId: pack.id, revisionId, position } });
  }

  const alreadyScheduled = await db.dailyPuzzle.findMany({
    where: { revisionId: { in: revisionIds } },
    orderBy: { dateKey: "asc" },
  });
  for (const puzzle of alreadyScheduled) {
    if (!puzzle.published) {
      await db.dailyPuzzle.update({ where: { id: puzzle.id }, data: { published: true } });
    }
  }
  const scheduledRevisionIds = new Set(alreadyScheduled.map((puzzle) => puzzle.revisionId));
  let candidateDate = currentScheduleDate();
  let nextPuzzleNumber = (await db.dailyPuzzle.findFirst({
    orderBy: { puzzleNumber: "desc" },
    select: { puzzleNumber: true },
  }))?.puzzleNumber ?? 0;
  for (const revisionId of revisionIds) {
    if (scheduledRevisionIds.has(revisionId)) continue;
    let dateKey = candidateDate.toString();
    while (await db.dailyPuzzle.findUnique({ where: { dateKey }, select: { id: true } })) {
      candidateDate = candidateDate.add({ days: 1 });
      dateKey = candidateDate.toString();
    }
    nextPuzzleNumber += 1;
    await db.dailyPuzzle.create({
      data: { dateKey, revisionId, puzzleNumber: nextPuzzleNumber, published: true },
    });
    candidateDate = candidateDate.add({ days: 1 });
  }
}

export async function seedPrivateLibrary(): Promise<void> {
  if (!privateLibraryModeEnabled() || process.env.MEDIA_STORAGE !== "filesystem") {
    throw new Error(
      "Private library seeding requires PRIVATE_LIBRARY_MODE=true, DATABASE_KIND=sqlite, MEDIA_STORAGE=filesystem, and a non-Vercel process.",
    );
  }
  const youtubeApiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!youtubeApiKey) {
    throw new Error(
      "Private library seeding requires YOUTUBE_API_KEY in .env.local so official-video metadata can be verified through YouTube Data API v3.",
    );
  }
  const root = mediaRoot();
  const manifest = await readAndValidateManifest(root);
  const verifiedVideos = await verifyOfficialVideos(youtubeApiKey);
  const db = await database();
  const revisionIds = await db.$transaction(async (transaction) => {
    const seededRevisionIds: string[] = [];
    for (const song of PRIVATE_LIBRARY_SONGS) {
      const video = verifiedVideos.get(song.slug);
      if (!video) throw new Error(`YouTube verification was not completed for ${song.slug}`);
      const artist = await upsertArtist(transaction, song);
      const songRecord = await upsertSong(transaction, song, artist.id, video);
      seededRevisionIds.push(
        await upsertArrangement(transaction, manifest, song, songRecord.id),
      );
    }
    await upsertPackAndSchedule(transaction, seededRevisionIds);
    return seededRevisionIds;
  }, { timeout: 30_000 });
  for (const song of PRIVATE_LIBRARY_SONGS) {
    const video = verifiedVideos.get(song.slug);
    if (!video) continue;
    process.stdout.write(
      `Verified ${song.title} — ${video.viewCount.toLocaleString("en-US")} official-video views.\n`,
    );
  }
  process.stdout.write(
    `Seeded ${revisionIds.length} private local puzzles, one pack, and ${revisionIds.length} daily dates.\n`,
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  seedPrivateLibrary()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabaseForTests();
    });
}
