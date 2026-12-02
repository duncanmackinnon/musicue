import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PRIVATE_LIBRARY_SONGS } from "@/data/private-library";
import {
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
} from "@/lib/catalog/private-audio-contract";
import {
  bulkPrivateLibraryRevisionFingerprint,
  type BulkPrivateLibrarySeedTrack,
} from "@/lib/catalog/private-library-seed";
import { privateLibraryIdentitySuggestionsSchema } from "@/lib/catalog/private-library-identity-suggestions";
import { privateLibraryMusicBrainzEvidenceSchema } from "@/lib/catalog/private-library-musicbrainz-evidence";
import { selectedManualCatalogueEvidenceFingerprint } from "@/lib/catalog/private-library-review-evidence";
import {
  privateLibrarySeparationInputFingerprint,
  privateLibraryTechnicalSlug,
} from "@/lib/catalog/private-library-separation";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";
import {
  formatContentReadiness,
  inspectContentReadiness,
} from "@/lib/server/content-readiness";

const temporaryDirectories: string[] = [];

type SQLiteDatabase = {
  close(): void;
  exec(source: string): void;
};

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (fileName: string) => SQLiteDatabase;
};

const standardApiKey = `AIza${"A".repeat(35)}`;

function pcm24Wav(marker = 1): Buffer {
  const frames = 44_100 * 24;
  const dataBytes = frames * 2 * 3;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44_100, 24);
  wav.writeUInt32LE(44_100 * 6, 28);
  wav.writeUInt16LE(6, 32);
  wav.writeUInt16LE(24, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  wav[44] = marker;
  return wav;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function temporaryProject(): Promise<string> {
  const project = await mkdtemp(path.join(tmpdir(), "musicue-content-readiness-"));
  temporaryDirectories.push(project);
  return project;
}

const environment = (overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv => ({
  DATABASE_KIND: "sqlite",
  DATABASE_URL: "file:./prisma/dev.db",
  MEDIA_STORAGE: "filesystem",
  MEDIA_ROOT: "var/media",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  PRIVATE_LIBRARY_MODE: "false",
  PRIVATE_LIBRARY_SOURCE_ROOT: "var/source-audio/private",
  NODE_ENV: "development",
  ...overrides,
});

describe("content readiness", () => {
  it("identifies legacy watch-page and MIDI-v1 artifacts without rewriting them", async () => {
    const project = await temporaryProject();
    const corpusPath = path.join(project, "var/corpus/youtube/discovered.v1.json");
    const manifestPath = path.join(project, "var/media/private/manifest.json");
    await Promise.all([
      mkdir(path.dirname(corpusPath), { recursive: true }),
      mkdir(path.dirname(manifestPath), { recursive: true }),
    ]);
    const legacyCorpus = JSON.stringify({
      schemaVersion: 1,
      provider: "YOUTUBE",
      candidates: [{ videoId: "M7lc1UVf-VE", hydrationMethod: "YOUTUBE_WATCH_PAGE" }],
    });
    const legacyManifest = JSON.stringify({
      generator: "musicue-private-midi-synth",
      generatorVersion: 1,
      arrangements: [],
    });
    await Promise.all([
      writeFile(corpusPath, legacyCorpus),
      writeFile(manifestPath, legacyManifest),
    ]);

    const report = await inspectContentReadiness({
      cwd: project,
      environment: environment(),
      now: new Date("2026-08-10T12:00:00.000Z"),
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });

    expect(report.facts.corpusKind).toBe("LEGACY_WATCH_PAGE");
    expect(report.facts.manifestKind).toBe("LEGACY_MIDI_V1");
    expect(report.facts.bulkInventoryKind).toBe("MISSING");
    expect(report.facts.sourceFilesRequired).toBe(0);
    expect(report.facts.missingSourceSlugs).toEqual([]);
    expect(report.stages.find((stage) => stage.id === "youtube-corpus-import")?.status)
      .toBe("LEGACY");
    expect(report.stages.find((stage) => stage.id === "private-library-seed")?.status)
      .toBe("LEGACY");
    expect(await readFile(corpusPath, "utf8")).toBe(legacyCorpus);
    expect(await readFile(manifestPath, "utf8")).toBe(legacyManifest);
  });

  it("labels the old fixed-five v2 manifest and discovery corpus as legacy", async () => {
    const project = await temporaryProject();
    const sourceRoot = path.join(project, "var/source-audio/private");
    const mediaRoot = path.join(project, "var/media");
    const corpusPath = path.join(project, "var/corpus/youtube/discovered.v1.json");
    await Promise.all([
      mkdir(sourceRoot, { recursive: true }),
      mkdir(path.dirname(corpusPath), { recursive: true }),
    ]);
    await Promise.all(PRIVATE_LIBRARY_SONGS.map((song) =>
      writeFile(path.join(sourceRoot, `${song.slug}.wav`), "operator-supplied-test-source")));

    const arrangements = [];
    for (const song of PRIVATE_LIBRARY_SONGS) {
      const stems = [];
      for (const definition of song.stems) {
        const storageKey = `private/v${PRIVATE_AUDIO_GENERATOR_VERSION}/${song.slug}/${String(definition.slot).padStart(2, "0")}.wav`;
        const assetPath = path.join(mediaRoot, ...storageKey.split("/"));
        await mkdir(path.dirname(assetPath), { recursive: true });
        await writeFile(assetPath, "v2-test-stem");
        stems.push({ storageKey });
      }
      arrangements.push({ slug: song.slug, stems });
    }
    await writeFile(path.join(mediaRoot, "private/manifest.json"), JSON.stringify({
      generator: PRIVATE_AUDIO_GENERATOR,
      generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
      provenance: { sourceAudioUsed: true, separatedSourceAudio: true },
      format: {
        sampleRate: 44_100,
        channels: 2,
        bitsPerSample: 24,
        frameCount: 44_100 * 24,
      },
      arrangements,
    }));
    await writeFile(corpusPath, JSON.stringify({
      schemaVersion: 1,
      provider: "YOUTUBE",
      generatedAt: "2026-08-10T10:00:00.000Z",
      sources: [{
        discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
        playlistId: "PL1234567890",
      }],
      candidates: [{
        videoId: "M7lc1UVf-VE",
        videoTitle: "Observed public video",
        channelId: "channel-id",
        channelTitle: "Observed channel",
        viewCount: "123456",
        durationSeconds: 120,
        fetchedAt: "2026-08-10T10:00:00.000Z",
        hydrationMethod: "YOUTUBE_DATA_API_V3",
        sourceRefs: [{
          discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
          playlistId: "PL1234567890",
          rank: 1,
        }],
      }],
    }));
    const apiKey = "secret-key-that-must-not-be-printed";

    const report = await inspectContentReadiness({
      cwd: project,
      environment: environment({
        PRIVATE_LIBRARY_MODE: "true",
        YOUTUBE_API_KEY: apiKey,
      }),
      now: new Date("2026-08-10T12:00:00.000Z"),
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });

    expect(report.facts.corpusKind).toBe("LEGACY_DATA_API_CORPUS");
    expect(report.facts.manifestKind).toBe("LEGACY_FIXED_FIVE_V2");
    expect(report.facts.bulkInventoryKind).toBe("MISSING");
    expect(report.facts.youtubeApiKeyValidShape).toBe(false);
    expect(report.stages.find((stage) => stage.id === "private-audio-generation")?.status)
      .toBe("BLOCKED");
    expect(report.stages.find((stage) => stage.id === "private-library-seed")?.status)
      .toBe("LEGACY");
    expect(formatContentReadiness(report)).toContain("legacy fixed-five");
    expect(formatContentReadiness(report)).not.toContain(apiKey);
    expect(JSON.stringify(report)).not.toContain(apiKey);
  });

  it("binds reviews to the selected MusicBrainz recording and recognizes seeded rows", async () => {
    const project = await temporaryProject();
    const videoId = "dQw4w9WgXcQ";
    const now = new Date("2026-08-10T12:00:00.000Z");
    const sourceRoot = path.join(project, "var/source-audio/private");
    const sourceRelativePath = `Example Artist - Example Song [${videoId}].mp3`;
    const sourceBytes = Buffer.from("operator-supplied-source", "utf8");
    const sourceSha256 = createHash("sha256").update(sourceBytes).digest("hex");
    const inventoryPath = path.join(project, "var/private-library/inventory.v1.json");
    const evidencePath = path.join(project, "var/private-library/youtube.v1.json");
    const suggestionsPath = path.join(
      project,
      "var/private-library/identity-suggestions.v1.json",
    );
    const releaseEvidencePath = path.join(
      project,
      "var/private-library/release-evidence.v1.json",
    );
    const reviewedPath = path.join(project, "var/private-library/reviewed.v1.json");
    await Promise.all([
      mkdir(sourceRoot, { recursive: true }),
      mkdir(path.dirname(inventoryPath), { recursive: true }),
      mkdir(path.join(project, "prisma"), { recursive: true }),
    ]);
    await writeFile(path.join(sourceRoot, sourceRelativePath), sourceBytes);

    const source = {
      relativePath: sourceRelativePath,
      sha256: sourceSha256,
      bytes: sourceBytes.byteLength,
      extension: ".mp3" as const,
      durationSeconds: 180,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 60,
    };
    const inventoryJson = JSON.stringify({
      schemaVersion: 1,
      sourceRoot: "var/source-audio/private",
      entries: [{ youtubeVideoId: videoId, source, status: "AWAITING_METADATA" }],
    });
    await writeFile(inventoryPath, inventoryJson);
    const inventorySha256 = createHash("sha256").update(inventoryJson).digest("hex");

    const observedIdentity = {
      videoId,
      videoTitle: "Example Artist - Example Song (Official Video)",
      channelId: "official-channel",
    };
    const approvalFingerprint = youtubeApprovalFingerprint(observedIdentity);
    const youtubeEvidenceJson = JSON.stringify({
      schemaVersion: 1,
      evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA",
      provider: "YOUTUBE_DATA_API_V3",
      generatedAt: "2026-08-10T11:00:00.000Z",
      inventorySha256,
      sourceRoot: "var/source-audio/private",
      entries: [{
        youtubeVideoId: videoId,
        source,
        youtube: {
          ...observedIdentity,
          channelTitle: "Example Artist",
          viewCount: "20000000",
          publishedAt: "2024-01-01T00:00:00.000Z",
          duration: "PT3M",
          fetchedAt: "2026-08-10T11:00:00.000Z",
          publicAvailability: {
            privacyStatus: "public",
            embeddable: true,
            publicStatsViewable: true,
          },
        },
      }],
      missingVideoIds: [],
    });
    await writeFile(evidencePath, youtubeEvidenceJson);
    const youtubeEvidenceSha256 = createHash("sha256").update(youtubeEvidenceJson).digest("hex");
    const appleEvidenceUrl = "https://music.apple.com/us/song/example/123456789";
    const suggestionsJson = JSON.stringify({
      schemaVersion: 1,
      evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS",
      provider: "APPLE_ITUNES_SEARCH_API",
      inventorySha256,
      youtubeEvidenceSha256,
      country: "US",
      queryLimit: 25,
      entries: [{
        youtubeVideoId: videoId,
        sourceSha256,
        youtubeApprovalFingerprint: approvalFingerprint,
        youtubeEvidenceStatus: "BOUND",
        status: "SUGGESTIONS_READY",
        queries: [{
          term: "Example Artist - Example Song",
          origins: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
          cacheKey: "a".repeat(64),
          fetchedAt: "2026-08-10T11:10:00.000Z",
        }],
        candidates: [{
          apple: {
            trackId: 123456789,
            trackName: "Example Song",
            artistName: "Example Artist",
            collectionName: "Example Album",
            releaseDate: "2024-01-01T00:00:00.000Z",
            primaryGenreName: "Pop",
            trackViewUrl: appleEvidenceUrl,
            trackTimeMillis: 180_000,
          },
          evidenceUrl: appleEvidenceUrl,
          suggestedReleaseYear: 2024,
          releaseYearEvidence: {
            kind: "APPLE_CATALOG_RELEASE_DATE",
            releaseDate: "2024-01-01T00:00:00.000Z",
            warning: "CATALOG_DATE_REQUIRES_REVIEW",
          },
          confidence: "HIGH",
          score: 100,
          reasons: [
            "TITLE_EXACT_IN_SOURCE_FILENAME",
            "ARTIST_EXACT_IN_SOURCE_FILENAME",
            "TITLE_EXACT_IN_YOUTUBE_TITLE",
            "ARTIST_EXACT_IN_YOUTUBE_TITLE",
          ],
          exactAgreement: {
            sourceFilename: { title: true, artist: true },
            youtubeVideoTitle: { title: true, artist: true },
          },
          discoveredBy: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
          reviewRequired: true,
        }],
      }],
      summary: {
        files: 1,
        searched: 1,
        pendingYouTubeEvidence: 0,
        withSuggestions: 1,
        highConfidenceCandidates: 1,
      },
    });
    await writeFile(suggestionsPath, suggestionsJson);
    const suggestionsSha256 = createHash("sha256").update(suggestionsJson).digest("hex");
    const recordingId = "12345678-1234-4123-8123-123456789abc";
    const unselectedRecordingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const releaseGroupId = "87654321-4321-4321-8321-cba987654321";
    const releaseYearEvidenceUrl = `https://musicbrainz.org/recording/${recordingId}`;
    const releaseEvidenceJson = JSON.stringify({
      schemaVersion: 1,
      evidenceType: "PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE",
      provider: "MUSICBRAINZ_WS_2",
      generatedAt: "2026-08-10T11:20:00.000Z",
      inventorySha256,
      youtubeEvidenceSha256,
      identitySuggestionsSha256: suggestionsSha256,
      queryLimit: 25,
      entries: [{
        youtubeVideoId: videoId,
        sourceSha256,
        youtubeApprovalFingerprint: approvalFingerprint,
        status: "MATCHED",
        appleIdentity: {
          trackId: 123456789,
          title: "Example Song",
          artist: "Example Artist",
        },
        query: {
          cacheKey: "b".repeat(64),
          title: "Example Song",
          artist: "Example Artist",
          fetchedAt: "2026-08-10T11:20:00.000Z",
        },
        matches: [{
          recordingId: unselectedRecordingId,
          title: "Example Song",
          artistCredit: "Example Artist",
          score: 100,
          firstReleaseDate: "2025-01-01",
          firstReleaseYear: 2025,
          releaseGroupIds: [releaseGroupId],
          evidenceUrl: `https://musicbrainz.org/recording/${unselectedRecordingId}`,
          reasons: [
            "TITLE_NORMALIZED_EXACT",
            "ARTIST_NORMALIZED_EXACT",
            "FIRST_RELEASE_DATE_PRESENT",
            "RELEASE_GROUP_PRESENT",
          ],
        }, {
          recordingId,
          title: "Example Song",
          artistCredit: "Example Artist",
          score: 100,
          firstReleaseDate: "2024-01-01",
          firstReleaseYear: 2024,
          releaseGroupIds: [releaseGroupId],
          evidenceUrl: releaseYearEvidenceUrl,
          reasons: [
            "TITLE_NORMALIZED_EXACT",
            "ARTIST_NORMALIZED_EXACT",
            "FIRST_RELEASE_DATE_PRESENT",
            "RELEASE_GROUP_PRESENT",
          ],
        }],
        selectedRecordingId: recordingId,
        selectionReasons: ["EARLIEST_COMPLETE_FIRST_RELEASE_DATE"],
        releaseYearChecks: {
          selectedFirstReleaseYear: 2024,
          appleCatalogueYear: 2024,
          selectedVideoUploadYear: 2024,
          passes: true,
        },
      }],
      summary: { files: 1, matched: 1, ambiguous: 0, incomplete: 0, unresolved: 0 },
    });
    await writeFile(releaseEvidencePath, releaseEvidenceJson);
    const reviewRecord = {
        identity: {
          ...observedIdentity,
          approvalFingerprint,
        },
        reviewedAt: "2026-08-10T11:30:00.000Z",
        reviewedBy: "MusiCue deterministic MusicBrainz exact-match importer v2",
        decision: "APPROVED",
        associationConfirmed: true,
        song: {
          slug: "example-song",
          title: "Example Song",
          artist: "Example Artist",
          album: "Example Album",
          releaseYear: 2024,
          releaseYearEvidenceUrl,
          titleAliases: [],
          artistAliases: [],
          genres: ["Pop"],
          difficulty: "MEDIUM",
        },
      } as const;
    await writeFile(reviewedPath, JSON.stringify({
      schemaVersion: 1,
      records: [reviewRecord],
    }));

    const settings = {
      generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
      durationSeconds: 24,
      sampleRate: 44_100,
      model: "htdemucs_ft",
      device: "auto",
      segmentSeconds: 6,
      overlap: 0.25,
      shifts: 1,
      contextSeconds: 4,
      roles: ["drums", "bass", "other", "vocals"] as const,
    };
    const inputFingerprint = privateLibrarySeparationInputFingerprint({
      youtubeVideoId: videoId,
      sourceSha256,
      excerptStartSeconds: source.excerptStartSeconds,
      settings,
    });
    const revisionFingerprint = bulkPrivateLibraryRevisionFingerprint({
      review: reviewRecord,
      checkpoint: { inputFingerprint },
    } as unknown as BulkPrivateLibrarySeedTrack);
    const technicalSlug = privateLibraryTechnicalSlug(videoId);
    // Meaningful-role filtering may legitimately leave two or three layers.
    // The database readiness audit must not mistake those for incomplete rows.
    const roles = ["drums", "other", "vocals"] as const;
    const stems = [];
    for (const [index, role] of roles.entries()) {
      const slot = index + 1;
      const fileName = `${String(slot).padStart(2, "0")}-${role}.wav`;
      const storageKey = `private/v2/${technicalSlug}/${fileName}`;
      const stemBytes = pcm24Wav(slot);
      const stemPath = path.join(project, "var/media", ...storageKey.split("/"));
      await mkdir(path.dirname(stemPath), { recursive: true });
      await writeFile(stemPath, stemBytes);
      stems.push({
        slot,
        role,
        instrument: role === "other" ? "Accompaniment" : `${role[0]?.toUpperCase()}${role.slice(1)}`,
        label: `Separated ${role}`,
        fileName,
        relativePath: `v2/${technicalSlug}/${fileName}`,
        storageKey,
        sha256: createHash("sha256").update(stemBytes).digest("hex"),
        bytes: stemBytes.byteLength,
        sampleRate: 44_100,
        channels: 2,
        bitsPerSample: 24,
        frameCount: 44_100 * 24,
        durationSeconds: 24,
        peakDbfs: -1.5,
        rmsDbfs: -18,
        dcOffset: 0,
        crestFactor: 4,
        stereoDifferenceRms: 0.1,
        waveformPeaks: [0.1, 0.2],
      });
    }
    const checkpointPath = path.join(
      project,
      "var/media/private/checkpoints/current/checkpoint.json",
    );
    await mkdir(path.dirname(checkpointPath), { recursive: true });
    await writeFile(checkpointPath, JSON.stringify({
      schemaVersion: 1,
      youtubeVideoId: videoId,
      inputFingerprint,
      source,
      completedAt: "2026-08-10T11:45:00.000Z",
      arrangement: {
        slug: technicalSlug,
        durationSeconds: 24,
        commonMixGain: 0.8,
        limiterCeilingDbfs: -1.5,
        progressiveMixes: roles.map((_, index) => ({
          revealedStems: index + 1,
          peak: 0.8,
          peakDbfs: -1.9,
          rms: 0.1,
          rmsDbfs: -20,
        })),
        source: {
          fileName: sourceRelativePath,
          sha256: sourceSha256,
          bytes: sourceBytes.byteLength,
          excerptStartSeconds: source.excerptStartSeconds,
          excerptDurationSeconds: 24,
        },
        separation: {
          engine: "test",
          version: "1",
          model: settings.model,
          device: settings.device,
          segmentSeconds: settings.segmentSeconds,
          overlap: settings.overlap,
          shifts: settings.shifts,
          contextSeconds: settings.contextSeconds,
          runtime: { torchVersion: null, sampleRate: 44_100 },
        },
        reconstruction: { correlation: 0.99, relativeErrorDb: -40 },
        stems,
      },
    }));

    const databasePath = path.join(project, "prisma/dev.db");
    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE "Song" (id TEXT PRIMARY KEY, youtubeVideoId TEXT);
      CREATE TABLE "Arrangement" (id TEXT PRIMARY KEY, songId TEXT, status TEXT, publicKey TEXT);
      CREATE TABLE "ArrangementRevision" (
        id TEXT PRIMARY KEY,
        arrangementId TEXT,
        sourceFingerprint TEXT,
        selectable INTEGER
      );
      CREATE TABLE "MediaAsset" (
        id TEXT PRIMARY KEY,
        storageKey TEXT,
        storageKind TEXT,
        contentType TEXT,
        bytes INTEGER,
        checksumSha256 TEXT,
        sampleRate INTEGER,
        frameCount INTEGER,
        durationMs INTEGER,
        quarantined INTEGER
      );
      CREATE TABLE "Stem" (
        id TEXT PRIMARY KEY,
        revisionId TEXT,
        mediaAssetId TEXT,
        slot INTEGER,
        instrument TEXT,
        label TEXT,
        trimStartMs INTEGER,
        trimEndMs INTEGER
      );
      CREATE TABLE "Pack" (id TEXT PRIMARY KEY, slug TEXT, published INTEGER);
      CREATE TABLE "PackItem" (packId TEXT, revisionId TEXT);
      INSERT INTO "Song" VALUES ('song-1', '${videoId}');
      INSERT INTO "Arrangement" VALUES ('arrangement-1', 'song-1', 'PRIVATE', 'private-youtube-test');
      INSERT INTO "ArrangementRevision" VALUES ('revision-1', 'arrangement-1', '${revisionFingerprint}', 1);
      ${stems.map((stem, index) => `
        INSERT INTO "MediaAsset" VALUES (
          'asset-${index + 1}',
          '${stem.storageKey}',
          'FILESYSTEM',
          'audio/wav',
          ${stem.bytes},
          '${stem.sha256}',
          ${stem.sampleRate},
          ${stem.frameCount},
          24000,
          0
        );
        INSERT INTO "Stem" VALUES (
          'stem-${index + 1}',
          'revision-1',
          'asset-${index + 1}',
          ${stem.slot},
          '${stem.instrument}',
          '${stem.label}',
          0,
          NULL
        );
      `).join("\n")}
      INSERT INTO "Pack" VALUES ('pack-1', 'private-library', 1);
      INSERT INTO "PackItem" VALUES ('pack-1', 'revision-1');
    `);
    database.close();

    const readinessEnvironment = environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: standardApiKey,
    });
    const releaseEvidenceBytes = await readFile(releaseEvidencePath);
    await rm(releaseEvidencePath);
    const withoutReleaseEvidence = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(withoutReleaseEvidence.facts.bulkReleaseEvidenceKind).toBe("MISSING");
    expect(withoutReleaseEvidence.facts.bulkReviewedKind).toBe("UNBOUND");
    expect(withoutReleaseEvidence.stages.find((stage) => stage.id === "youtube-corpus-import")?.status)
      .toBe("BLOCKED");
    await writeFile(releaseEvidencePath, releaseEvidenceBytes);

    const before = await Promise.all([
      readFile(inventoryPath),
      readFile(evidencePath),
      readFile(suggestionsPath),
      readFile(releaseEvidencePath),
      readFile(reviewedPath),
      readFile(checkpointPath),
      readFile(databasePath),
    ]);
    const report = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    const after = await Promise.all([
      readFile(inventoryPath),
      readFile(evidencePath),
      readFile(suggestionsPath),
      readFile(releaseEvidencePath),
      readFile(reviewedPath),
      readFile(checkpointPath),
      readFile(databasePath),
    ]);

    expect(report.overall, JSON.stringify(report, null, 2)).toBe("READY");
    expect(report.facts).toMatchObject({
      youtubeApiKeyPresent: true,
      youtubeApiKeyValidShape: true,
      sourceFilesReady: 1,
      sourceFilesRequired: 1,
      bulkInventoryKind: "CURRENT",
      bulkInventoryCount: 1,
      bulkYouTubeEvidenceKind: "CURRENT",
      bulkYouTubeEvidenceCount: 1,
      bulkReleaseEvidenceKind: "CURRENT",
      bulkReleaseEvidenceBound: true,
      bulkReleaseEvidenceMatchedCount: 1,
      bulkReviewedKind: "CURRENT",
      bulkReviewedApprovedCount: 1,
      bulkReviewedResolvedCount: 1,
      bulkReviewedUnresolvedCount: 0,
      bulkCheckpointKind: "CURRENT",
      bulkCheckpointCount: 1,
      bulkSeedableCount: 1,
    });
    expect(report.inventory).toMatchObject({
      bulkPrivateSongs: 1,
      bulkPrivateArrangements: 1,
      bulkPrivateSelectableRevisions: 1,
      bulkPrivateCheckpointBoundRevisions: 1,
      bulkPrivatePackItems: 1,
    });
    expect(report.stages.filter((stage) => stage.status === "BLOCKED" || stage.status === "LEGACY"))
      .toEqual([]);
    expect(formatContentReadiness(report)).toContain("Separation checkpoints: CURRENT (1/1)");
    expect(formatContentReadiness(report)).toContain(
      "Original-release evidence: CURRENT (1 exact match(es); input binding=current)",
    );
    expect(formatContentReadiness(report)).not.toContain(standardApiKey);
    expect(after).toEqual(before);

    const originalInventory = await readFile(inventoryPath);
    const partialAudioInventory = JSON.parse(originalInventory.toString("utf8")) as {
      entries: Array<{
        youtubeVideoId: string;
        source: { relativePath: string };
      }>;
    };
    const secondSourceRelativePath = "Second track [zQw4w9WgXcQ].wav";
    partialAudioInventory.entries.push({
      ...partialAudioInventory.entries[0]!,
      youtubeVideoId: "zQw4w9WgXcQ",
      source: {
        ...partialAudioInventory.entries[0]!.source,
        relativePath: secondSourceRelativePath,
      },
    });
    await writeFile(path.join(sourceRoot, secondSourceRelativePath), sourceBytes);
    await writeFile(inventoryPath, JSON.stringify(partialAudioInventory));
    const partialAudio = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(partialAudio.stages.find((stage) => stage.id === "private-audio-generation")?.status)
      .toBe("PARTIAL");
    await writeFile(inventoryPath, originalInventory);
    await rm(path.join(sourceRoot, secondSourceRelativePath));

    const databaseWithStalePlayableRevision = new DatabaseSync(databasePath);
    databaseWithStalePlayableRevision.exec(`
      INSERT INTO "ArrangementRevision" VALUES ('revision-stale', 'arrangement-1', '${"e".repeat(64)}', 1);
      ${stems.map((stem, index) => `
        INSERT INTO "Stem" VALUES (
          'stem-stale-${index + 1}',
          'revision-stale',
          'asset-${index + 1}',
          ${stem.slot},
          '${stem.instrument}',
          '${stem.label}',
          0,
          NULL
        );
      `).join("\n")}
      INSERT INTO "PackItem" VALUES ('pack-1', 'revision-stale');
    `);
    databaseWithStalePlayableRevision.close();
    const stalePlayableRevision = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(stalePlayableRevision.inventory).toMatchObject({
      bulkPrivateSelectableRevisions: 2,
      bulkPrivateCheckpointBoundRevisions: 1,
      bulkPrivatePackItems: 2,
    });
    expect(stalePlayableRevision.stages.find((stage) => stage.id === "private-library-playback"))
      .toMatchObject({ status: "BLOCKED" });
    const restoredPlayableDatabase = new DatabaseSync(databasePath);
    restoredPlayableDatabase.exec(`
      DELETE FROM "PackItem" WHERE revisionId = 'revision-stale';
      DELETE FROM "Stem" WHERE revisionId = 'revision-stale';
      DELETE FROM "ArrangementRevision" WHERE id = 'revision-stale';
    `);
    restoredPlayableDatabase.close();

    const changedDatabase = new DatabaseSync(databasePath);
    changedDatabase.exec('UPDATE "MediaAsset" SET bytes = bytes + 1 WHERE id = \'asset-1\'');
    changedDatabase.close();
    const databaseMetadataDrift = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(databaseMetadataDrift.inventory?.bulkPrivateCheckpointBoundRevisions).toBe(0);
    const restoredDatabase = new DatabaseSync(databasePath);
    restoredDatabase.exec('UPDATE "MediaAsset" SET bytes = bytes - 1 WHERE id = \'asset-1\'');
    restoredDatabase.close();

    const originalReview = await readFile(reviewedPath);
    const incompleteReview = JSON.parse(originalReview.toString("utf8")) as {
      records: unknown[];
    };
    incompleteReview.records = [];
    await writeFile(reviewedPath, JSON.stringify(incompleteReview));
    const partial = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(partial.stages.find((stage) => stage.id === "youtube-corpus-import")?.status)
      .toBe("PARTIAL");
    expect(partial.facts).toMatchObject({
      bulkReviewedResolvedCount: 0,
      bulkReviewedUnresolvedCount: 1,
      bulkSeedableCount: 0,
    });

    const changedReview = JSON.parse(originalReview.toString("utf8")) as {
      records: Array<{ song: { title: string } }>;
    };
    changedReview.records[0]!.song.title = "A different selected song";
    await writeFile(reviewedPath, JSON.stringify(changedReview));
    const metadataDrift = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(metadataDrift.facts.bulkReviewedKind).toBe("UNBOUND");
    expect(metadataDrift.facts.bulkSeedableCount).toBe(0);
    await writeFile(reviewedPath, originalReview);

    const manualReview = JSON.parse(originalReview.toString("utf8")) as {
      records: Array<{
        reviewedBy: string;
        evidenceBinding?: {
          kind: "MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1";
          appleTrackId: number;
          musicBrainzRecordingId: string;
          pendingItemFingerprint: string;
          pendingOptionFingerprint: string;
          selectedEvidenceFingerprint: string;
        };
        song: { releaseYear: number; releaseYearEvidenceUrl: string };
      }>;
    };
    const manualSuggestion = privateLibraryIdentitySuggestionsSchema.parse(
      JSON.parse(suggestionsJson) as unknown,
    ).entries[0]!.candidates[0]!;
    const manualRelease = privateLibraryMusicBrainzEvidenceSchema.parse(
      JSON.parse(releaseEvidenceJson) as unknown,
    ).entries[0]!.matches.find((match) => match.recordingId === unselectedRecordingId)!;
    manualReview.records[0]!.reviewedBy = "Fixture human reviewer";
    manualReview.records[0]!.song.releaseYear = 2025;
    manualReview.records[0]!.song.releaseYearEvidenceUrl =
      `https://musicbrainz.org/recording/${unselectedRecordingId}`;
    manualReview.records[0]!.evidenceBinding = {
      kind: "MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1",
      appleTrackId: manualSuggestion.apple.trackId,
      musicBrainzRecordingId: manualRelease.recordingId,
      pendingItemFingerprint: "c".repeat(64),
      pendingOptionFingerprint: "d".repeat(64),
      selectedEvidenceFingerprint: selectedManualCatalogueEvidenceFingerprint({
        sourceSha256,
        youtubeApprovalFingerprint: approvalFingerprint,
        appleCandidate: manualSuggestion,
        musicBrainzMatch: manualRelease,
      }),
    };
    await writeFile(reviewedPath, JSON.stringify(manualReview));
    const manualSelection = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(manualSelection.facts.bulkReviewedKind).toBe("CURRENT");
    expect(manualSelection.facts.bulkSeedableCount).toBe(1);
    await writeFile(reviewedPath, originalReview);

    const firstStemPath = path.join(project, "var/media", ...stems[0]!.storageKey.split("/"));
    const originalStem = await readFile(firstStemPath);
    const changedStem = Buffer.from(originalStem);
    changedStem[44] = changedStem[44]! ^ 0xff;
    await writeFile(firstStemPath, changedStem);
    const stemDrift = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(stemDrift.facts.bulkCheckpointKind).toBe("INVALID");
    expect(stemDrift.facts.bulkCheckpointCount).toBe(0);
    expect(stemDrift.facts.bulkSeedableCount).toBe(0);
    expect(stemDrift.inventory?.bulkPrivateCheckpointBoundRevisions).toBe(0);
    expect(stemDrift.stages.find((stage) => stage.id === "private-library-playback")?.status)
      .toBe("BLOCKED");
    await writeFile(firstStemPath, originalStem);

    const changedSource = Buffer.from(sourceBytes);
    changedSource[0] = changedSource[0]! ^ 0xff;
    await writeFile(path.join(sourceRoot, sourceRelativePath), changedSource);
    const sourceDrift = await inspectContentReadiness({
      cwd: project,
      environment: readinessEnvironment,
      now,
      toolAvailability: { ffmpeg: true, ffprobe: true, separator: true },
    });
    expect(sourceDrift.facts.sourceFilesReady).toBe(0);
    expect(sourceDrift.facts.bulkSeedableCount).toBe(0);
  }, 20_000);
});
