import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  assertProductionDraftImportEnvironment,
  importProductionDraftBundle,
  planProductionDraftImport,
  type InspectedQuarantineObject,
  type ProductionDraftBundleItem,
  type ProductionDraftImportRuntime,
  type ProductionQuarantineStorage,
} from "@/lib/catalog/private-library-production-import";
import {
  PRODUCTION_RENDERER_PROVENANCE,
  type ProductionDraftBundleManifest,
} from "@/lib/catalog/private-library-production-bundle";
import {
  assertProductionDraftImportMigration,
  PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION,
} from "@/lib/server/production-draft-import";
import {
  loadExplicitImportEnvironment,
  parseProductionDraftImportArguments,
} from "../../../scripts/import-private-library-production-bundle";

const VIDEO_ID = "dQw4w9WgXcQ";
const HASH = "a".repeat(64);
const APPLY_ENVIRONMENT = {
  NODE_ENV: "production",
  DATABASE_KIND: "postgresql",
  MEDIA_STORAGE: "blob",
  PRIVATE_LIBRARY_MODE: "false",
  VERCEL_ENV: "production",
  POSTGRES_URL: "postgresql://production-db.example.com/musicue?sslmode=require",
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test_value",
};

const temporaryRoots: string[] = [];

function digest(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function bundleFixture(stemPayloads: readonly Buffer[]): ProductionDraftBundleManifest {
  const stems = stemPayloads.map((payload, index) => {
    const role = (["drums", "bass"] as const)[index]!;
    return {
      assetId: `asset-${String(index + 1).repeat(32)}`,
      slot: index + 1,
      role,
      instrument: role === "drums" ? "Drums" : "Bass",
      label: role === "drums" ? "Drums" : "Bass",
      bundlePath: `items/${VIDEO_ID}/media/0${index + 1}-${role}.wav`,
      contentType: "audio/wav" as const,
      bytes: payload.byteLength,
      sha256: digest(payload),
      sampleRate: 44_100 as const,
      channels: 2 as const,
      bitsPerSample: 24 as const,
      frameCount: 1_058_400,
      durationMs: 24_000 as const,
      waveformPeaks: [0.1],
    };
  });
  const item = {
    importKey: `youtube-${"1".repeat(32)}`,
    youtubeVideoId: VIDEO_ID,
    catalogueApprovalFingerprint: HASH,
    catalogue: {
      slug: "fixture-song",
      title: "Fixture Song",
      artist: "Fixture Artist",
      album: "Fixture Album",
      releaseYear: 2024,
      releaseYearEvidenceUrl: "https://musicbrainz.org/fixture",
      titleAliases: [],
      artistAliases: [],
      genres: ["Pop"],
      difficulty: "MEDIUM",
      youtube: {
        videoId: VIDEO_ID,
        reviewedVideoTitle: "Fixture Song",
        reviewedChannelId: "fixture-channel",
        viewCount: null,
        viewsVerified: false,
        refreshRequired: true,
      },
    },
    rights: { status: "RIGHTS_UNKNOWN" },
    arrangement: {
      status: "DRAFT",
      durationMs: 24_000,
      sampleRate: 44_100,
      synchronizationConfirmedAt: null,
      publishedAt: null,
      hints: [
        { position: 1, type: "ERA", content: "Released in 2024", penalty: 75 },
        { position: 2, type: "FACT", content: "A fixture", penalty: 75 },
        { position: 3, type: "FACT", content: "Test only", penalty: 75 },
      ],
      stems,
    },
    provenance: {
      artifactFingerprint: HASH,
      recreationInputFingerprint: HASH,
      profile: "hybrid",
      execution: "HYBRID",
      completedAt: "2026-09-08T12:00:00.000Z",
      audioReviewedAt: "2026-09-08T13:00:00.000Z",
      audioReviewedBy: "Fixture Reviewer",
      sourceSha256: HASH,
      orchestration: { bytes: 100, sha256: HASH },
      runnerReceipt: { bytes: 100, sha256: HASH },
      midi: { bundlePath: `items/${VIDEO_ID}/evidence/transcription.mid`, bytes: 100, sha256: HASH },
      renderReceipt: { bytes: 100, sha256: HASH },
      models: [{
        repository: "MuScriptor/muscriptor-small",
        repositoryUrl: "https://huggingface.co/MuScriptor/muscriptor-small",
        variant: "small",
        license: "CC-BY-NC-4.0",
        weightsSha256: HASH,
        publicationClearanceRecorded: false,
      }],
      renderer: {
        name: "fixture",
        version: "1",
        soundfont: PRODUCTION_RENDERER_PROVENANCE.soundfont.name,
        soundfontSha256: PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256,
        soundfontSourceUrl: PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl,
        soundfontLicenseIdentifier: null,
        soundfontLicenseReviewRequired: true,
        fluidsynthVersion: PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version,
        fluidsynthSha256: PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256,
        fluidsynthDistributionUrl:
          PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
        fluidsynthArchiveSha256:
          PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
      },
    },
    knownPublicationBlockers: [
      "LIVE_YOUTUBE_REFRESH_REQUIRED",
      "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
      "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
      "RIGHTS_EVIDENCE_REQUIRED",
    ],
  } as unknown as ProductionDraftBundleItem;
  return {
    schemaVersion: 1,
    kind: "MUSICUE_PRODUCTION_DRAFT_BUNDLE",
    generatedAt: "2026-09-08T14:00:00.000Z",
    sourceInputs: {
      inventorySha256: HASH,
      reviewedCatalogueSha256: HASH,
      audioReviewsSha256: HASH,
      rightsSha256: null,
      automaticCatalogueEvidence: null,
      manualCatalogueEvidence: null,
      toolchainAcknowledgementFingerprint: HASH,
    },
    policy: {
      intent: "DRAFT_IMPORT_ONLY",
      arrangementStatus: "DRAFT",
      revisionPublishedAt: null,
      mediaQuarantined: true,
      createDailyPuzzle: false,
      createPackItems: false,
      requireLiveYouTubeRefresh: true,
      requireAdminSynchronizationConfirmation: true,
      requireAdminPublicationValidation: true,
      toolchainLicenseReviewRequired: true,
      toolchainPublicationClearanceRecorded: false,
    },
    items: [item],
    bundleId: "b".repeat(64),
    manifestFingerprint: "c".repeat(64),
  };
}

async function fixtureDirectory(payloads: readonly Buffer[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-production-import-"));
  temporaryRoots.push(root);
  const manifest = bundleFixture(payloads);
  for (const [index, stem] of manifest.items[0]!.arrangement.stems.entries()) {
    const target = path.join(root, ...stem.bundlePath.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, payloads[index]!);
  }
  return root;
}

class FakeStorage implements ProductionQuarantineStorage {
  readonly objects = new Map<string, InspectedQuarantineObject>();
  readonly uploads: string[] = [];
  readonly preflight = vi.fn(async () => undefined);

  async inspect(storageKey: string) {
    return this.objects.get(storageKey) ?? null;
  }

  async putIfAbsent(input: { storageKey: string; payload: Buffer; contentType: "audio/wav" }) {
    if (this.objects.has(input.storageKey)) throw new Error("overwrite attempted");
    this.uploads.push(input.storageKey);
    this.objects.set(input.storageKey, {
      bytes: input.payload.byteLength,
      sha256: digest(input.payload),
      contentType: input.contentType,
    });
  }
}

function fakeRuntime(storage = new FakeStorage()) {
  const imported = new Set<string>();
  const repository = {
    calls: [] as string[],
    preflight: vi.fn(async () => undefined),
    async upsertDraftItem(input: { item: ProductionDraftBundleItem }) {
      this.calls.push(input.item.importKey);
      const status = imported.has(input.item.importKey) ? "resumed" as const : "created" as const;
      imported.add(input.item.importKey);
      return { status, revisionId: "revision-fixture" };
    },
  };
  const close = vi.fn(async () => undefined);
  return { storage, repository, close } satisfies ProductionDraftImportRuntime;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

describe("production draft import", () => {
  it("requires the completed PostgreSQL migration that introduces source-bound drafts", () => {
    expect(() => assertProductionDraftImportMigration([])).toThrow(/missing completed migration/u);
    expect(() => assertProductionDraftImportMigration([{
      migration_name: PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION,
      finished_at: null,
      rolled_back_at: null,
    }])).toThrow(/missing completed migration/u);
    expect(() => assertProductionDraftImportMigration([{
      migration_name: PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION,
      finished_at: new Date("2026-09-08T12:00:00.000Z"),
      rolled_back_at: new Date("2026-09-08T12:01:00.000Z"),
    }])).toThrow(/missing completed migration/u);
    expect(() => assertProductionDraftImportMigration([{
      migration_name: PRODUCTION_DRAFT_IMPORT_REQUIRED_MIGRATION,
      finished_at: new Date("2026-09-08T12:00:00.000Z"),
      rolled_back_at: null,
    }])).not.toThrow();
  });

  it("defaults its CLI to a non-mutating plan", () => {
    expect(parseProductionDraftImportArguments(["--bundle", "bundle"])).toEqual({
      help: false,
      apply: false,
      bundleDirectory: "bundle",
    });
    expect(parseProductionDraftImportArguments(["--bundle", "bundle", "--apply"]).apply)
      .toBe(true);
    expect(parseProductionDraftImportArguments([
      "--bundle", "bundle",
      "--env-file", ".env.production-import.local",
    ]).environmentFile).toBe(".env.production-import.local");
    expect(() => parseProductionDraftImportArguments([])).toThrow(/--bundle/u);
  });

  it("requires the exact production PostgreSQL and private Blob environment", () => {
    expect(() => assertProductionDraftImportEnvironment(APPLY_ENVIRONMENT)).not.toThrow();
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      DATABASE_KIND: "sqlite",
    })).toThrow(/postgresql/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      BLOB_READ_WRITE_TOKEN: undefined,
    })).toThrow(/BLOB_READ_WRITE_TOKEN/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      VERCEL_OIDC_TOKEN: "oidc-fixture",
      BLOB_STORE_ID: "store-fixture",
    })).toThrow(/exactly one private Blob authentication method/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      VERCEL_ENV: "preview",
    })).toThrow(/VERCEL_ENV=production/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      VERCEL_ENV: undefined,
    })).toThrow(/VERCEL_ENV=production/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      PRIVATE_LIBRARY_MODE: undefined,
    })).toThrow(/PRIVATE_LIBRARY_MODE=false/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      DATABASE_URL: "postgresql://different-db.example.com/musicue?sslmode=require",
    })).toThrow(/different POSTGRES_URL and DATABASE_URL/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "file:./wrong.db",
      DATABASE_URL: "postgresql://production-db.example.com/musicue?sslmode=require",
    })).toThrow(/PostgreSQL POSTGRES_URL or DATABASE_URL/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://replace-with-production-url",
    })).toThrow(/placeholder PostgreSQL URL/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      BLOB_READ_WRITE_TOKEN: "replace-with-production-private-blob-token",
    })).toThrow(/placeholder BLOB_READ_WRITE_TOKEN/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://production-db.example.com/musicue",
    })).toThrow(/sslmode=require/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://production-db.example.com/musicue?sslmode=require&sslmode=disable",
    })).toThrow(/sslmode=require/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://127.0.0.1/musicue?sslmode=require",
    })).toThrow(/loopback or local/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://[::1]/musicue?sslmode=require",
    })).toThrow(/loopback or local/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      POSTGRES_URL: "postgresql://db.localhost/musicue?sslmode=require",
    })).toThrow(/loopback or local/u);
    expect(() => assertProductionDraftImportEnvironment({
      ...APPLY_ENVIRONMENT,
      BLOB_STORE_ID: "store-fixture",
    })).toThrow(/both VERCEL_OIDC_TOKEN and BLOB_STORE_ID/u);
  });

  it("replaces the complete allowlisted environment when an explicit file is used", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "musicue-production-env-"));
    temporaryRoots.push(root);
    const environmentFile = path.join(root, ".env.production-import.local");
    await writeFile(environmentFile, [
      'NODE_ENV="production"',
      'DATABASE_KIND="postgresql"',
      'MEDIA_STORAGE="blob"',
      'PRIVATE_LIBRARY_MODE="false"',
      'VERCEL_ENV="production"',
      'DATABASE_URL="postgresql://fresh.example.invalid/musicue"',
      'BLOB_READ_WRITE_TOKEN="fresh-token"',
      'UNRELATED_VALUE="must-not-load"',
      "",
    ].join("\n"));
    const environment: Record<string, string | undefined> = {
      POSTGRES_URL: "postgresql://stale.example.invalid/musicue",
      BLOB_STORE_ID: "stale-store",
      UNRELATED_VALUE: "preserved",
    };

    await loadExplicitImportEnvironment(environmentFile, environment);

    expect(environment).toMatchObject({
      NODE_ENV: "production",
      DATABASE_KIND: "postgresql",
      MEDIA_STORAGE: "blob",
      PRIVATE_LIBRARY_MODE: "false",
      VERCEL_ENV: "production",
      DATABASE_URL: "postgresql://fresh.example.invalid/musicue",
      BLOB_READ_WRITE_TOKEN: "fresh-token",
      UNRELATED_VALUE: "preserved",
    });
    expect(environment.POSTGRES_URL).toBeUndefined();
    expect(environment.BLOB_STORE_ID).toBeUndefined();
  });

  it("verifies and plans without constructing remote clients", async () => {
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    const directory = await fixtureDirectory(payloads);
    const manifest = bundleFixture(payloads);
    const verifyBundle = vi.fn(async () => manifest);
    const createRuntime = vi.fn(async () => fakeRuntime());

    const result = await importProductionDraftBundle({
      bundleDirectory: directory,
      verifyBundle,
      createRuntime,
    });

    expect(result.mode).toBe("PLAN");
    expect(result.plan).toMatchObject({
      itemCount: 1,
      assetCount: 2,
      invariants: {
        arrangementStatus: "DRAFT",
        mediaQuarantined: true,
        createDailyPuzzle: false,
        createPackItems: false,
        uploadEvidenceArtifacts: false,
      },
    });
    expect(verifyBundle).toHaveBeenCalledOnce();
    expect(createRuntime).not.toHaveBeenCalled();
  });

  it("uploads only WAVs, reads them back, and resumes exact prior work", async () => {
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    const directory = await fixtureDirectory(payloads);
    const manifest = bundleFixture(payloads);
    const runtime = fakeRuntime();
    const run = () => importProductionDraftBundle({
      bundleDirectory: directory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      verifyBundle: async () => manifest,
      createRuntime: async () => runtime,
    });

    const first = await run();
    const second = await run();

    expect(first).toMatchObject({
      mode: "APPLY",
      uploadedAssets: 2,
      resumedAssets: 0,
      createdItems: 1,
      failures: [],
    });
    expect(second).toMatchObject({
      mode: "APPLY",
      uploadedAssets: 0,
      resumedAssets: 2,
      resumedItems: 1,
      failures: [],
    });
    expect(runtime.storage.uploads).toHaveLength(2);
    expect(runtime.repository.preflight).toHaveBeenCalledTimes(2);
    expect(runtime.storage.preflight).toHaveBeenCalledTimes(2);
    expect(runtime.storage.uploads.every((key) =>
      key.startsWith("quarantine/musicue-draft-v1/youtube-") && key.endsWith(".wav")))
      .toBe(true);
    expect(runtime.repository.calls).toHaveLength(2);
    expect(runtime.close).toHaveBeenCalledTimes(2);
  });

  it("preflights PostgreSQL and Blob before uploading or writing any item", async () => {
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    const directory = await fixtureDirectory(payloads);
    const manifest = bundleFixture(payloads);
    const runtime = fakeRuntime();
    runtime.repository.preflight.mockRejectedValueOnce(new Error("database unavailable"));

    await expect(importProductionDraftBundle({
      bundleDirectory: directory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      verifyBundle: async () => manifest,
      createRuntime: async () => runtime,
    })).rejects.toThrow(/database unavailable/u);

    expect(runtime.storage.preflight).not.toHaveBeenCalled();
    expect(runtime.storage.uploads).toHaveLength(0);
    expect(runtime.repository.calls).toHaveLength(0);
    expect(runtime.close).toHaveBeenCalledOnce();

    const blobRuntime = fakeRuntime();
    blobRuntime.storage.preflight.mockRejectedValueOnce(new Error("blob unavailable"));
    await expect(importProductionDraftBundle({
      bundleDirectory: directory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      verifyBundle: async () => manifest,
      createRuntime: async () => blobRuntime,
    })).rejects.toThrow(/blob unavailable/u);

    expect(blobRuntime.repository.preflight).toHaveBeenCalledOnce();
    expect(blobRuntime.storage.uploads).toHaveLength(0);
    expect(blobRuntime.repository.calls).toHaveLength(0);
    expect(blobRuntime.close).toHaveBeenCalledOnce();
  });

  it("rejects changed local or existing remote bytes before a database upsert", async () => {
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    const directory = await fixtureDirectory(payloads);
    const manifest = bundleFixture(payloads);
    const firstStem = manifest.items[0]!.arrangement.stems[0]!;
    await writeFile(
      path.join(directory, ...firstStem.bundlePath.split("/")),
      Buffer.from("tampered"),
    );
    const runtime = fakeRuntime();
    const localResult = await importProductionDraftBundle({
      bundleDirectory: directory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      verifyBundle: async () => manifest,
      createRuntime: async () => runtime,
    });
    expect(localResult.failures[0]?.message).toMatch(/changed after verification/u);
    expect(runtime.repository.calls).toHaveLength(0);

    const cleanDirectory = await fixtureDirectory(payloads);
    const mismatchedStorage = new FakeStorage();
    const plan = planProductionDraftImport(manifest);
    mismatchedStorage.objects.set(plan.items[0]!.assets[0]!.storageKey, {
      bytes: 1,
      sha256: digest(Buffer.from("wrong")),
      contentType: "audio/wav",
    });
    const remoteRuntime = fakeRuntime(mismatchedStorage);
    const remoteResult = await importProductionDraftBundle({
      bundleDirectory: cleanDirectory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      verifyBundle: async () => manifest,
      createRuntime: async () => remoteRuntime,
    });
    expect(remoteResult.failures[0]?.message).toMatch(/does not match/u);
    expect(remoteRuntime.repository.calls).toHaveLength(0);
  });

  it("rejects a bundle asset reached through a symbolic directory after verification", async () => {
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    const directory = await fixtureDirectory(payloads);
    const manifest = bundleFixture(payloads);
    const mediaDirectory = path.dirname(path.join(
      directory,
      ...manifest.items[0]!.arrangement.stems[0]!.bundlePath.split("/"),
    ));
    const relocated = path.join(path.dirname(mediaDirectory), "relocated-media");
    await rename(mediaDirectory, relocated);
    await symlink(
      relocated,
      mediaDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );
    const runtime = fakeRuntime();

    const result = await importProductionDraftBundle({
      bundleDirectory: directory,
      apply: true,
      environment: APPLY_ENVIRONMENT,
      // Model a filesystem swap after the full verifier returned.
      verifyBundle: async () => manifest,
      createRuntime: async () => runtime,
    });

    expect(result.failures[0]?.message).toMatch(/symbolic/u);
    expect(runtime.storage.uploads).toHaveLength(0);
    expect(runtime.repository.calls).toHaveLength(0);
  });

  it("verifies the bundle before rejecting an unsafe apply environment", async () => {
    const calls: string[] = [];
    const payloads = [Buffer.from("stem-one"), Buffer.from("stem-two")];
    await expect(importProductionDraftBundle({
      bundleDirectory: "fixture",
      apply: true,
      environment: { ...APPLY_ENVIRONMENT, NODE_ENV: "development" },
      verifyBundle: async () => {
        calls.push("verify");
        return bundleFixture(payloads);
      },
      createRuntime: async () => {
        calls.push("runtime");
        return fakeRuntime();
      },
    })).rejects.toThrow(/NODE_ENV=production/u);
    expect(calls).toEqual(["verify"]);
  });
});
