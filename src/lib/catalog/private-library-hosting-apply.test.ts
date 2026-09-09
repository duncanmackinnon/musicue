import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  applyHostedPrivateLibrary,
  type HostedPrivateLibraryPlan,
  type HostedPrivateRuntime,
  type InspectedHostedPrivateObject,
} from "@/lib/catalog/private-library-hosting";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

const environment = {
  NODE_ENV: "production",
  DATABASE_KIND: "postgresql",
  MEDIA_STORAGE: "blob",
  PRIVATE_LIBRARY_MODE: "false",
  PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "true",
  VERCEL: "1",
  VERCEL_ENV: "production",
  DATABASE_URL: "postgresql://user:pass@db.example.com/musicue?sslmode=require",
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_valid-token",
  YOUTUBE_API_KEY: `AIza${"a".repeat(35)}`,
};

describe("hosted private apply", () => {
  it("uploads directly once and verifies the same object on a resumed run", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "musicue-host-apply-"));
    temporaryDirectories.push(directory);
    const sourcePath = path.join(directory, "verified.wav");
    const payload = Buffer.from("verified audio fixture");
    const digest = createHash("sha256").update(payload).digest("hex");
    await writeFile(sourcePath, payload);
    const plan = {
      mode: "PLAN",
      authoritativeFullRun: true,
      planId: "plan",
      generatedAt: "2026-09-09T12:00:00.000Z",
      itemCount: 1,
      assetCount: 1,
      totalAudioBytes: payload.byteLength,
      items: [{
        candidate: { youtubeVideoId: "testVideo01" },
        assets: [{
          assetId: "asset-fixture",
          storageKey: "private/musicue-hosted-v1/artifact/01-hash.wav",
          sourcePath,
          contentType: "audio/wav",
          bytes: payload.byteLength,
          sha256: digest,
        }],
      }],
    } as unknown as HostedPrivateLibraryPlan;
    let stored: InspectedHostedPrivateObject | null = null;
    let puts = 0;
    let databaseMode: "created" | "resumed" = "created";
    const reconciledRevisionIds: string[][] = [];
    const reconciliationScopes: boolean[] = [];
    const runtime = (): HostedPrivateRuntime => ({
      storage: {
        preflight: vi.fn(async () => undefined),
        inspect: vi.fn(async () => stored),
        putIfAbsent: vi.fn(async (input) => {
          puts += 1;
          stored = {
            bytes: input.payload.byteLength,
            sha256: createHash("sha256").update(input.payload).digest("hex"),
            contentType: input.contentType,
          };
        }),
      },
      repository: {
        preflight: vi.fn(async () => undefined),
        upsertPrivateItem: vi.fn(async () => ({ status: databaseMode, revisionId: "revision" })),
        reconcilePackAndSchedule: vi.fn(async (input) => {
          reconciledRevisionIds.push([...input.eligibleRevisionIds]);
          reconciliationScopes.push(input.authoritativeFullRun);
          return {
            playableRevisions: 1,
            scheduledChanges: databaseMode === "created" ? 1 : 0,
            retiredRevisions: 0,
          };
        }),
      },
    });

    const first = await applyHostedPrivateLibrary({
      plan,
      environment,
      createRuntime: async () => runtime(),
    });
    expect(first).toMatchObject({
      uploadedAssets: 1,
      resumedAssets: 0,
      createdItems: 1,
      failures: [],
    });
    databaseMode = "resumed";
    const second = await applyHostedPrivateLibrary({
      plan,
      environment,
      createRuntime: async () => runtime(),
    });
    expect(second).toMatchObject({
      uploadedAssets: 0,
      resumedAssets: 1,
      resumedItems: 1,
      failures: [],
    });
    expect(puts).toBe(1);
    expect(reconciledRevisionIds).toEqual([["revision"], ["revision"]]);
    expect(reconciliationScopes).toEqual([true, true]);
  });

  it("keeps reconciliation additive when any item in a full plan fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "musicue-host-failure-"));
    temporaryDirectories.push(directory);
    const sourcePath = path.join(directory, "verified.wav");
    const payload = Buffer.from("verified audio fixture");
    const digest = createHash("sha256").update(payload).digest("hex");
    await writeFile(sourcePath, payload);
    const plan = {
      mode: "PLAN",
      authoritativeFullRun: true,
      planId: "plan",
      generatedAt: "2026-09-09T12:00:00.000Z",
      itemCount: 1,
      assetCount: 1,
      totalAudioBytes: payload.byteLength,
      items: [{
        candidate: { youtubeVideoId: "testVideo01" },
        assets: [{
          assetId: "asset-fixture",
          storageKey: "private/musicue-hosted-v1/artifact/01-hash.wav",
          sourcePath,
          contentType: "audio/wav",
          bytes: payload.byteLength,
          sha256: digest,
        }],
      }],
    } as unknown as HostedPrivateLibraryPlan;
    let stored: InspectedHostedPrivateObject | null = null;
    let reconciliationInput: {
      eligibleRevisionIds: readonly string[];
      authoritativeFullRun: boolean;
    } | undefined;
    const result = await applyHostedPrivateLibrary({
      plan,
      environment,
      createRuntime: async () => ({
        storage: {
          preflight: vi.fn(async () => undefined),
          inspect: vi.fn(async () => stored),
          putIfAbsent: vi.fn(async (input) => {
            stored = {
              bytes: input.payload.byteLength,
              sha256: createHash("sha256").update(input.payload).digest("hex"),
              contentType: input.contentType,
            };
          }),
        },
        repository: {
          preflight: vi.fn(async () => undefined),
          upsertPrivateItem: vi.fn(async () => {
            throw new Error("database fixture failure");
          }),
          reconcilePackAndSchedule: vi.fn(async (input) => {
            reconciliationInput = input;
            return { playableRevisions: 0, scheduledChanges: 0, retiredRevisions: 0 };
          }),
        },
      }),
    });

    expect(result.failures).toHaveLength(1);
    expect(result.uploadedAssets).toBe(1);
    expect(reconciliationInput).toEqual({
      eligibleRevisionIds: [],
      authoritativeFullRun: false,
    });
  });

  it("verifies assets with four workers and commits only after every worker finishes", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "musicue-host-concurrency-"));
    temporaryDirectories.push(directory);
    const assets = await Promise.all(Array.from({ length: 6 }, async (_, index) => {
      const payload = Buffer.from(`verified audio fixture ${index + 1}`);
      const sourcePath = path.join(directory, `verified-${index + 1}.wav`);
      await writeFile(sourcePath, payload);
      return {
        assetId: `asset-${index + 1}`,
        storageKey: `private/musicue-hosted-v1/artifact/${index + 1}.wav`,
        sourcePath,
        contentType: "audio/wav" as const,
        bytes: payload.byteLength,
        sha256: createHash("sha256").update(payload).digest("hex"),
      };
    }));
    const plan = {
      mode: "PLAN",
      authoritativeFullRun: true,
      planId: "plan",
      generatedAt: "2026-09-09T12:00:00.000Z",
      itemCount: 1,
      assetCount: assets.length,
      totalAudioBytes: assets.reduce((total, asset) => total + asset.bytes, 0),
      items: [{ candidate: { youtubeVideoId: "testVideo01" }, assets }],
    } as unknown as HostedPrivateLibraryPlan;
    const storedByKey = new Map<string, InspectedHostedPrivateObject>();
    let activeUploads = 0;
    let maximumActiveUploads = 0;
    let enteredUploads = 0;
    let releaseFirstWave!: () => void;
    const firstWave = new Promise<void>((resolve) => {
      releaseFirstWave = resolve;
    });
    let databaseObservation: { storedAssets: number; activeUploads: number } | undefined;
    const upsertPrivateItem = vi.fn(async () => {
      databaseObservation = {
        storedAssets: storedByKey.size,
        activeUploads,
      };
      return { status: "created" as const, revisionId: "revision" };
    });

    const result = await applyHostedPrivateLibrary({
      plan,
      environment,
      createRuntime: async () => ({
        storage: {
          preflight: vi.fn(async () => undefined),
          inspect: vi.fn(async (storageKey) => storedByKey.get(storageKey) ?? null),
          putIfAbsent: vi.fn(async (input) => {
            activeUploads += 1;
            maximumActiveUploads = Math.max(maximumActiveUploads, activeUploads);
            enteredUploads += 1;
            if (enteredUploads === 4) releaseFirstWave();
            await firstWave;
            storedByKey.set(input.storageKey, {
              bytes: input.payload.byteLength,
              sha256: createHash("sha256").update(input.payload).digest("hex"),
              contentType: input.contentType,
            });
            activeUploads -= 1;
          }),
        },
        repository: {
          preflight: vi.fn(async () => undefined),
          upsertPrivateItem,
          reconcilePackAndSchedule: vi.fn(async () => ({
            playableRevisions: 1,
            scheduledChanges: 1,
            retiredRevisions: 0,
          })),
        },
      }),
    });

    expect(maximumActiveUploads).toBe(4);
    expect(databaseObservation).toEqual({ storedAssets: 6, activeUploads: 0 });
    expect(upsertPrivateItem).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      uploadedAssets: 6,
      resumedAssets: 0,
      createdItems: 1,
      failures: [],
    });
  });
});
