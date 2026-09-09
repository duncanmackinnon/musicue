import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { inspectLocalReadiness } from "../../../scripts/local-readiness.mjs";

const temporaryRoots: string[] = [];

async function fixtureRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-readiness-"));
  temporaryRoots.push(root);
  await Promise.all([
    mkdir(path.join(root, "node_modules", "next"), { recursive: true }),
    mkdir(path.join(root, "node_modules", "tsx"), { recursive: true }),
    mkdir(path.join(root, "prisma"), { recursive: true }),
    mkdir(path.join(root, "var", "media", "private"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(root, "node_modules", "next", "package.json"), "{}"),
    writeFile(path.join(root, "node_modules", "tsx", "package.json"), "{}"),
    writeFile(path.join(root, "prisma", "dev.db"), "sqlite"),
  ]);
  return root;
}

function environment(overrides: Record<string, string> = {}) {
  const values = {
    DATABASE_KIND: "sqlite",
    DATABASE_URL: "file:./prisma/dev.db",
    MEDIA_STORAGE: "filesystem",
    MEDIA_ROOT: "var/media",
    PRIVATE_LIBRARY_MODE: "false",
    PRIVATE_LIBRARY_SOURCE_ROOT: "var/source-audio/private",
    SESSION_SECRET: "s".repeat(43),
    TOKEN_HASH_SECRET: "t".repeat(43),
    ADMIN_PASSWORD_HASH: `scrypt:${Buffer.alloc(16, 1).toString("base64url")}:${Buffer.alloc(64, 2).toString("base64url")}`,
    YOUTUBE_API_KEY: "",
    ...overrides,
  };
  return `${Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join("\n")}\n`;
}

const validYouTubeApiKey = `AIza${"a".repeat(35)}`;
const checkpointFingerprint = "a".repeat(64);

async function writeBulkCheckpoint(
  root: string,
  roles: readonly ("drums" | "bass" | "other" | "vocals")[] = [
    "drums", "bass", "other", "vocals",
  ],
) {
  const videoId = "dQw4w9WgXcQ";
  const slug = "youtube-0123456789abcdef01234567";
  const sourceSha256 = "b".repeat(64);
  const stems = [];
  for (const [index, role] of roles.entries()) {
    const storageKey = `private/v2/${slug}/content-hash/${index + 1}-${role}.wav`;
    const assetPath = path.join(root, "var", "media", ...storageKey.split("/"));
    await mkdir(path.dirname(assetPath), { recursive: true });
    await writeFile(assetPath, "stem");
    stems.push({
      slot: index + 1,
      role,
      instrument: role,
      label: `${role} layer`,
      fileName: `${index + 1}-${role}.wav`,
      relativePath: `v2/${slug}/content-hash/${index + 1}-${role}.wav`,
      storageKey,
      sha256: String(index + 1).repeat(64),
      bytes: 4,
      sampleRate: 44_100,
      channels: 2,
      bitsPerSample: 24,
      frameCount: 44_100 * 24,
      durationSeconds: 24,
      peakDbfs: -1,
      rmsDbfs: -12,
      dcOffset: 0,
      crestFactor: 2,
      stereoDifferenceRms: 0.1,
      waveformPeaks: [0.5],
    });
  }
  const checkpointPath = path.join(
    root,
    "var",
    "media",
    "private",
    "checkpoints",
    "video-hash",
    `${checkpointFingerprint}.json`,
  );
  await mkdir(path.dirname(checkpointPath), { recursive: true });
  await writeFile(checkpointPath, JSON.stringify({
    schemaVersion: 1,
    youtubeVideoId: videoId,
    inputFingerprint: checkpointFingerprint,
    source: {
      relativePath: `Artist - Song [${videoId}].aac`,
      extension: ".aac",
      sha256: sourceSha256,
      bytes: 100,
      durationSeconds: 60,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 20,
    },
    completedAt: "2026-08-11T12:00:00.000Z",
    arrangement: {
      slug,
      durationSeconds: 24,
      commonMixGain: 0.75,
      limiterCeilingDbfs: -1.5,
      progressiveMixes: roles.map((_, index) => ({
        revealedStems: index + 1,
        peak: 0.5,
        peakDbfs: -6,
        rms: 0.2,
        rmsDbfs: -14,
      })),
      source: {
        fileName: `Artist - Song [${videoId}].aac`,
        sha256: sourceSha256,
        bytes: 100,
        excerptStartSeconds: 20,
        excerptDurationSeconds: 24,
      },
      separation: {
        engine: "demucs",
        version: "4.0.1",
        model: "htdemucs_ft",
        device: "cuda",
        segmentSeconds: 6,
        overlap: 0.25,
        shifts: 1,
        contextSeconds: 4,
        runtime: { torchVersion: "2.0.1", sampleRate: 44_100 },
      },
      reconstruction: { correlation: 0.99, relativeErrorDb: -20 },
      stems,
    },
  }));
}

function seedMatchingBulkDatabase(root: string) {
  const databasePath = path.join(root, "prisma", "dev.db");
  const database = new Database(databasePath);
  database.exec(`
    CREATE TABLE Pack (id TEXT PRIMARY KEY, slug TEXT NOT NULL, published INTEGER NOT NULL);
    CREATE TABLE Arrangement (id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE ArrangementRevision (
      id TEXT PRIMARY KEY,
      arrangementId TEXT NOT NULL,
      sourceFingerprint TEXT,
      selectable INTEGER NOT NULL
    );
    CREATE TABLE MediaAsset (
      id TEXT PRIMARY KEY,
      storageKey TEXT NOT NULL,
      checksumSha256 TEXT NOT NULL,
      quarantined INTEGER NOT NULL
    );
    CREATE TABLE Stem (
      id TEXT PRIMARY KEY,
      revisionId TEXT NOT NULL,
      mediaAssetId TEXT NOT NULL,
      slot INTEGER NOT NULL
    );
    CREATE TABLE PackItem (packId TEXT NOT NULL, revisionId TEXT NOT NULL);
    INSERT INTO Pack VALUES ('pack', 'private-library', 1);
    INSERT INTO Arrangement VALUES ('arrangement', 'PRIVATE');
    INSERT INTO ArrangementRevision VALUES (
      'revision', 'arrangement', '${"c".repeat(64)}', 1
    );
    INSERT INTO PackItem VALUES ('pack', 'revision');
  `);
  const insertAsset = database.prepare(
    "INSERT INTO MediaAsset VALUES (?, ?, ?, 0)",
  );
  const insertStem = database.prepare(
    "INSERT INTO Stem VALUES (?, 'revision', ?, ?)",
  );
  for (const [index, role] of ["drums", "bass", "other", "vocals"].entries()) {
    const slot = index + 1;
    const assetId = `asset-${slot}`;
    insertAsset.run(
      assetId,
      `private/v2/youtube-0123456789abcdef01234567/content-hash/${slot}-${role}.wav`,
      String(slot).repeat(64),
    );
    insertStem.run(`stem-${slot}`, assetId, slot);
  }
  database.close();
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("local readiness report", () => {
  it("reports runtime readiness independently from missing external content inputs", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment());

    const status = await inspectLocalReadiness(root);

    expect(status.localRuntime.ready).toBe(true);
    expect(status.youtubeMetadata).toMatchObject({ ready: false, apiKeyConfigured: false });
    expect(status.privateLibrary).toMatchObject({
      contentBootstrapReady: false,
      sourceRecordingCount: 0,
      generatedMediaKind: "missing",
      playable: false,
    });
  });

  it("labels old synthesized MIDI media and never considers it playable", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment({ PRIVATE_LIBRARY_MODE: "true" }));
    await writeFile(path.join(root, "var", "media", "private", "manifest.json"), JSON.stringify({
      generator: "musicue-private-midi-synth",
      generatorVersion: 1,
      provenance: { sourceAudioUsed: false },
    }));

    const status = await inspectLocalReadiness(root);

    expect(status.privateLibrary.generatedMediaKind).toBe("legacy-midi-synth");
    expect(status.privateLibrary.playable).toBe(false);
    expect(status.privateLibrary.playableBlockers).toContain("legacy-midi-assets-only");
  });

  it("requires a standard AIza key and recognizes AAC source recordings", async () => {
    const root = await fixtureRoot();
    const sourceRoot = path.join(root, "var", "source-audio", "private");
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(path.join(sourceRoot, "track.aac"), "operator source");
    await writeFile(path.join(root, ".env.local"), environment({
      YOUTUBE_API_KEY: "configured-key",
    }));

    const invalid = await inspectLocalReadiness(root);
    expect(invalid.youtubeMetadata).toMatchObject({
      ready: false,
      apiKeyConfigured: false,
      blockers: ["youtube-api-key-invalid"],
    });
    expect(invalid.privateLibrary.sourceRecordingCount).toBe(1);

    await writeFile(path.join(root, ".env.local"), environment({
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    expect((await inspectLocalReadiness(root)).youtubeMetadata.ready).toBe(true);
  });

  it("recognizes the aggregate source-separated v2 manifest as current playable content", async () => {
    const root = await fixtureRoot();
    const sourceRoot = path.join(root, "var", "source-audio", "private");
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(path.join(sourceRoot, "track.wav"), "operator source");
    await writeFile(path.join(root, ".env.local"), environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    await writeFile(path.join(root, "var", "media", "private", "manifest.json"), JSON.stringify({
      generator: "musicue-private-source-separation",
      generatorVersion: 2,
      provenance: { sourceAudioUsed: true, separatedSourceAudio: true },
    }));

    const status = await inspectLocalReadiness(root);

    expect(status.youtubeMetadata.ready).toBe(true);
    expect(status.privateLibrary).toMatchObject({
      contentBootstrapReady: true,
      sourceRecordingCount: 1,
      generatedMediaKind: "source-separated-v2",
      playable: true,
    });
  });

  it("reports valid bulk v2 checkpoints but does not call an unseeded database playable", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    await writeBulkCheckpoint(root);

    const unseeded = await inspectLocalReadiness(root);
    expect(unseeded.privateLibrary).toMatchObject({
      generatedMediaKind: "source-separated-bulk-v2",
      sourceSeparatedMediaReady: true,
      playable: false,
    });
    expect(unseeded.privateLibrary.playableBlockers)
      .toContain("private-library-database-not-seeded");

    await writeFile(path.join(root, "prisma", "dev.db"), "");
    seedMatchingBulkDatabase(root);
    const seeded = await inspectLocalReadiness(root);
    expect(seeded.privateLibrary.generatedMediaKind).toBe("source-separated-bulk-v2");
    expect(seeded.privateLibrary.playable).toBe(true);
    expect(seeded.privateLibrary.playableBlockers)
      .not.toContain("private-library-database-not-seeded");
  });

  it("does not match a seeded revision whose stored stem checksum differs", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    await writeBulkCheckpoint(root);
    await writeFile(path.join(root, "prisma", "dev.db"), "");
    seedMatchingBulkDatabase(root);
    const database = new Database(path.join(root, "prisma", "dev.db"));
    database.prepare("UPDATE MediaAsset SET checksumSha256 = ? WHERE id = 'asset-1'")
      .run("f".repeat(64));
    database.close();

    const status = await inspectLocalReadiness(root);

    expect(status.privateLibrary.playable).toBe(false);
    expect(status.privateLibrary.playableBlockers)
      .toContain("private-library-database-not-seeded");
  });

  it("accepts a contiguous canonical subset when Demucs finds no meaningful drum layer", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    await writeBulkCheckpoint(root, ["bass", "other", "vocals"]);

    const status = await inspectLocalReadiness(root);
    expect(status.privateLibrary).toMatchObject({
      generatedMediaKind: "source-separated-bulk-v2",
      sourceSeparatedMediaReady: true,
    });
  });

  it("ignores malformed or asset-less bulk checkpoints", async () => {
    const root = await fixtureRoot();
    await writeFile(path.join(root, ".env.local"), environment({
      PRIVATE_LIBRARY_MODE: "true",
      YOUTUBE_API_KEY: validYouTubeApiKey,
    }));
    const checkpointRoot = path.join(root, "var", "media", "private", "checkpoints");
    await mkdir(checkpointRoot, { recursive: true });
    await writeFile(path.join(checkpointRoot, "malformed.json"), "{not json");
    await writeFile(path.join(checkpointRoot, "asset-less.json"), JSON.stringify({
      schemaVersion: 1,
      youtubeVideoId: "dQw4w9WgXcQ",
      inputFingerprint: checkpointFingerprint,
    }));

    const status = await inspectLocalReadiness(root);
    expect(status.privateLibrary.generatedMediaKind).toBe("missing");
    expect(status.privateLibrary.sourceSeparatedMediaReady).toBe(false);
    expect(status.privateLibrary.playable).toBe(false);
  });
});
