import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import type { ProductionDraftBundleManifest } from "./private-library-production-bundle";
import { verifyProductionDraftBundle } from "./private-library-production-bundle";

const MAX_STEM_BYTES = 50 * 1024 * 1024;

export type ProductionDraftBundleItem = ProductionDraftBundleManifest["items"][number];

export type ProductionDraftAsset = {
  assetId: string;
  storageKey: string;
  bundlePath: string;
  contentType: "audio/wav";
  bytes: number;
  sha256: string;
  sampleRate: 44_100;
  frameCount: 1_058_400;
  durationMs: 24_000;
  waveformPeaks: number[];
};

export type ProductionDraftImportPlan = {
  mode: "PLAN";
  bundleId: string;
  manifestFingerprint: string;
  itemCount: number;
  assetCount: number;
  totalAudioBytes: number;
  items: Array<{
    importKey: string;
    youtubeVideoId: string;
    slug: string;
    rightsStatus: ProductionDraftBundleItem["rights"]["status"];
    knownPublicationBlockers: ProductionDraftBundleItem["knownPublicationBlockers"];
    assets: ProductionDraftAsset[];
  }>;
  invariants: {
    arrangementStatus: "DRAFT";
    revisionPublishedAt: null;
    mediaQuarantined: true;
    createDailyPuzzle: false;
    createPackItems: false;
    uploadEvidenceArtifacts: false;
  };
};

export type InspectedQuarantineObject = {
  bytes: number;
  sha256: string;
  contentType: string;
};

export interface ProductionQuarantineStorage {
  /** Read-only authentication/connectivity probe run before the first upload. */
  preflight(): Promise<void>;
  inspect(storageKey: string): Promise<InspectedQuarantineObject | null>;
  putIfAbsent(input: {
    storageKey: string;
    payload: Buffer;
    contentType: "audio/wav";
  }): Promise<void>;
}

export interface ProductionDraftRepository {
  /** Read-only database/schema probe run before the first upload. */
  preflight(): Promise<void>;
  upsertDraftItem(input: {
    bundleId: string;
    manifestFingerprint: string;
    item: ProductionDraftBundleItem;
    assets: ProductionDraftAsset[];
  }): Promise<{ status: "created" | "resumed"; revisionId: string }>;
}

export type ProductionDraftImportRuntime = {
  storage: ProductionQuarantineStorage;
  repository: ProductionDraftRepository;
  close?: () => Promise<void>;
};

export type ProductionDraftImportResult = {
  mode: "PLAN" | "APPLY";
  plan: ProductionDraftImportPlan;
  uploadedAssets: number;
  resumedAssets: number;
  createdItems: number;
  resumedItems: number;
  failures: Array<{ importKey: string; message: string }>;
};

type Environment = Record<string, string | undefined>;

function parsePostgresUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return ["postgres:", "postgresql:"].includes(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

function looksLikeCredentialPlaceholder(value: string): boolean {
  return /(?:replace-with|placeholder|example\.invalid|<|>|\.\.\.)/iu.test(value);
}

export function assertProductionDraftImportEnvironment(
  environment: Environment,
): void {
  if (environment.NODE_ENV !== "production") {
    throw new Error("Production draft import requires NODE_ENV=production.");
  }
  if (environment.DATABASE_KIND !== "postgresql") {
    throw new Error("Production draft import requires DATABASE_KIND=postgresql.");
  }
  if (environment.MEDIA_STORAGE !== "blob") {
    throw new Error("Production draft import requires MEDIA_STORAGE=blob.");
  }
  const postgresUrl = environment.POSTGRES_URL?.trim();
  const databaseUrl = environment.DATABASE_URL?.trim();
  const selectedDatabaseUrl = postgresUrl || databaseUrl;
  const parsedDatabaseUrl = parsePostgresUrl(selectedDatabaseUrl);
  if (!selectedDatabaseUrl || !parsedDatabaseUrl) {
    throw new Error("Production draft import requires a PostgreSQL POSTGRES_URL or DATABASE_URL.");
  }
  if (looksLikeCredentialPlaceholder(selectedDatabaseUrl)) {
    throw new Error("Production draft import refuses a placeholder PostgreSQL URL.");
  }
  if (postgresUrl && databaseUrl && postgresUrl !== databaseUrl) {
    throw new Error(
      "Production draft import refuses different POSTGRES_URL and DATABASE_URL values; remove the stale override or make them identical.",
    );
  }
  const databaseHost = parsedDatabaseUrl.hostname
    .toLocaleLowerCase("en-US")
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
  if (
    databaseHost === "localhost"
    || databaseHost.endsWith(".localhost")
    || databaseHost.startsWith("127.")
    || databaseHost === "0.0.0.0"
    || databaseHost === "::1"
    || databaseHost === "::"
    || databaseHost.endsWith(".local")
  ) {
    throw new Error("Production draft import refuses a loopback or local PostgreSQL host.");
  }
  const sslModes = parsedDatabaseUrl.searchParams.getAll("sslmode");
  if (
    sslModes.length !== 1
    || !new Set(["require", "verify-ca", "verify-full"]).has(sslModes[0] ?? "")
  ) {
    throw new Error("Production draft import requires PostgreSQL TLS via sslmode=require or stronger.");
  }
  const tokenAuth = Boolean(environment.BLOB_READ_WRITE_TOKEN?.trim());
  const oidcToken = Boolean(environment.VERCEL_OIDC_TOKEN?.trim());
  const oidcStore = Boolean(environment.BLOB_STORE_ID?.trim());
  if (oidcToken !== oidcStore) {
    throw new Error(
      "Production draft import requires both VERCEL_OIDC_TOKEN and BLOB_STORE_ID for OIDC authentication.",
    );
  }
  const oidcAuth = oidcToken && oidcStore;
  if (!tokenAuth && !oidcAuth) {
    throw new Error(
      "Production draft import requires BLOB_READ_WRITE_TOKEN or both VERCEL_OIDC_TOKEN and BLOB_STORE_ID.",
    );
  }
  if (tokenAuth && oidcAuth) {
    throw new Error(
      "Production draft import requires exactly one private Blob authentication method; remove the stale token or OIDC pair.",
    );
  }
  for (const [name, value] of [
    ["BLOB_READ_WRITE_TOKEN", environment.BLOB_READ_WRITE_TOKEN],
    ["VERCEL_OIDC_TOKEN", environment.VERCEL_OIDC_TOKEN],
    ["BLOB_STORE_ID", environment.BLOB_STORE_ID],
  ] as const) {
    if (value?.trim() && looksLikeCredentialPlaceholder(value)) {
      throw new Error(`Production draft import refuses placeholder ${name}.`);
    }
  }
  if (environment.VERCEL_ENV !== "production") {
    throw new Error("Production draft import requires VERCEL_ENV=production.");
  }
  if (environment.PRIVATE_LIBRARY_MODE?.trim().toLocaleLowerCase("en-US") !== "false") {
    throw new Error("Production draft import requires PRIVATE_LIBRARY_MODE=false explicitly.");
  }
}

export function productionQuarantineStorageKey(input: {
  item: Pick<ProductionDraftBundleItem, "importKey">;
  stem: Pick<ProductionDraftBundleItem["arrangement"]["stems"][number], "assetId" | "sha256">;
}): string {
  return `quarantine/musicue-draft-v1/${input.item.importKey}/${input.stem.assetId}-${input.stem.sha256.slice(0, 16)}.wav`;
}

export function planProductionDraftImport(
  manifest: ProductionDraftBundleManifest,
): ProductionDraftImportPlan {
  if (
    manifest.policy.intent !== "DRAFT_IMPORT_ONLY"
    || manifest.policy.arrangementStatus !== "DRAFT"
    || manifest.policy.revisionPublishedAt !== null
    || manifest.policy.mediaQuarantined !== true
    || manifest.policy.createDailyPuzzle !== false
    || manifest.policy.createPackItems !== false
    || manifest.policy.requireLiveYouTubeRefresh !== true
    || manifest.policy.requireAdminSynchronizationConfirmation !== true
    || manifest.policy.requireAdminPublicationValidation !== true
    || manifest.policy.toolchainLicenseReviewRequired !== true
    || manifest.policy.toolchainPublicationClearanceRecorded !== false
  ) {
    throw new Error("The verified bundle does not retain the mandatory draft-only policy.");
  }
  const seenStorageKeys = new Set<string>();
  const seenAssetIds = new Set<string>();
  const seenSlugs = new Set<string>();
  const items = manifest.items.map((item) => {
    if (seenSlugs.has(item.catalogue.slug)) {
      throw new Error(`Bundle contains a duplicate catalogue slug: ${item.catalogue.slug}.`);
    }
    seenSlugs.add(item.catalogue.slug);
    if (
      !item.knownPublicationBlockers.includes("LIVE_YOUTUBE_REFRESH_REQUIRED")
      || !item.knownPublicationBlockers.includes("ADMIN_SYNC_RECONFIRMATION_REQUIRED")
      || !item.knownPublicationBlockers.includes("TOOLCHAIN_LICENSE_REVIEW_REQUIRED")
    ) {
      throw new Error(`Bundle item ${item.importKey} is missing mandatory publication blockers.`);
    }
    const assets: ProductionDraftAsset[] = item.arrangement.stems.map((stem) => {
      const storageKey = productionQuarantineStorageKey({ item, stem });
      if (seenStorageKeys.has(storageKey)) {
        throw new Error(`Bundle resolves two stems to the same quarantine key: ${storageKey}`);
      }
      seenStorageKeys.add(storageKey);
      if (seenAssetIds.has(stem.assetId)) {
        throw new Error(`Bundle contains a duplicate media identity: ${stem.assetId}.`);
      }
      seenAssetIds.add(stem.assetId);
      if (
        stem.sampleRate !== 44_100
        || stem.frameCount !== 1_058_400
        || stem.durationMs !== 24_000
        || stem.bytes > MAX_STEM_BYTES
      ) {
        throw new Error(`Stem ${stem.assetId} is not production-shaped.`);
      }
      return {
        assetId: stem.assetId,
        storageKey,
        bundlePath: stem.bundlePath,
        contentType: stem.contentType,
        bytes: stem.bytes,
        sha256: stem.sha256,
        sampleRate: stem.sampleRate,
        frameCount: 1_058_400,
        durationMs: 24_000,
        waveformPeaks: stem.waveformPeaks,
      } satisfies ProductionDraftAsset;
    });
    return {
      importKey: item.importKey,
      youtubeVideoId: item.youtubeVideoId,
      slug: item.catalogue.slug,
      rightsStatus: item.rights.status,
      knownPublicationBlockers: item.knownPublicationBlockers,
      assets,
    };
  });
  return {
    mode: "PLAN",
    bundleId: manifest.bundleId,
    manifestFingerprint: manifest.manifestFingerprint,
    itemCount: items.length,
    assetCount: items.reduce((sum, item) => sum + item.assets.length, 0),
    totalAudioBytes: items.reduce(
      (sum, item) => sum + item.assets.reduce((itemSum, asset) => itemSum + asset.bytes, 0),
      0,
    ),
    items,
    invariants: {
      arrangementStatus: "DRAFT",
      revisionPublishedAt: null,
      mediaQuarantined: true,
      createDailyPuzzle: false,
      createPackItems: false,
      uploadEvidenceArtifacts: false,
    },
  };
}

function sha256(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function safeBundleFile(bundleDirectory: string, bundlePath: string): string {
  const root = path.resolve(bundleDirectory);
  const target = path.resolve(root, ...bundlePath.split("/"));
  if (!target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Bundle asset escapes its root: ${bundlePath}`);
  }
  return target;
}

async function readRegularBundleFile(
  bundleDirectory: string,
  bundlePath: string,
): Promise<Buffer> {
  const root = path.resolve(bundleDirectory);
  const target = safeBundleFile(root, bundlePath);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Bundle root must be a real directory, not a symbolic link.");
  }
  const relative = path.relative(root, target);
  let current = root;
  for (const segment of relative.split(path.sep).slice(0, -1)) {
    current = path.join(current, segment);
    const currentStat = await lstat(current);
    if (!currentStat.isDirectory() || currentStat.isSymbolicLink()) {
      throw new Error(`Bundle asset uses a symbolic or non-directory parent: ${bundlePath}`);
    }
  }
  const targetStat = await lstat(target);
  if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
    throw new Error(`Bundle asset must be a regular file: ${bundlePath}`);
  }
  const [canonicalRoot, canonicalTarget] = await Promise.all([
    realpath(root),
    realpath(target),
  ]);
  const canonicalRelative = path.relative(canonicalRoot, canonicalTarget);
  if (
    !canonicalRelative
    || canonicalRelative === ".."
    || canonicalRelative.startsWith(`..${path.sep}`)
    || path.isAbsolute(canonicalRelative)
  ) {
    throw new Error(`Bundle asset resolves outside its root: ${bundlePath}`);
  }
  return readFile(target);
}

function assertStoredObject(
  asset: ProductionDraftAsset,
  stored: InspectedQuarantineObject,
): void {
  if (
    stored.bytes !== asset.bytes
    || stored.sha256 !== asset.sha256
    || stored.contentType !== asset.contentType
  ) {
    throw new Error(`Existing quarantine object does not match ${asset.assetId}.`);
  }
}

export async function importProductionDraftBundle(input: {
  bundleDirectory: string;
  apply?: boolean;
  environment?: Environment;
  verifyBundle?: (directory: string) => Promise<ProductionDraftBundleManifest>;
  createRuntime?: () => Promise<ProductionDraftImportRuntime>;
}): Promise<ProductionDraftImportResult> {
  const bundleDirectory = path.resolve(input.bundleDirectory);
  const manifest = await (input.verifyBundle ?? verifyProductionDraftBundle)(bundleDirectory);
  const plan = planProductionDraftImport(manifest);
  if (!input.apply) {
    return {
      mode: "PLAN",
      plan,
      uploadedAssets: 0,
      resumedAssets: 0,
      createdItems: 0,
      resumedItems: 0,
      failures: [],
    };
  }

  assertProductionDraftImportEnvironment(input.environment ?? process.env);
  if (!input.createRuntime) {
    throw new Error("Production draft import runtime is unavailable.");
  }
  const runtime = await input.createRuntime();
  let uploadedAssets = 0;
  let resumedAssets = 0;
  let createdItems = 0;
  let resumedItems = 0;
  const failures: ProductionDraftImportResult["failures"] = [];
  try {
    // Both production dependencies must be reachable before either one is
    // mutated. In particular, do not strand Blob objects because the target
    // PostgreSQL database or schema was unavailable from the outset.
    await runtime.repository.preflight();
    await runtime.storage.preflight();
    for (const plannedItem of plan.items) {
      const item = manifest.items.find(
        (candidate) => candidate.importKey === plannedItem.importKey,
      );
      if (!item) throw new Error(`Verified bundle item disappeared: ${plannedItem.importKey}`);
      try {
        for (const asset of plannedItem.assets) {
          const payload = await readRegularBundleFile(bundleDirectory, asset.bundlePath);
          if (payload.byteLength !== asset.bytes || sha256(payload) !== asset.sha256) {
            throw new Error(`Bundle WAV changed after verification: ${asset.bundlePath}`);
          }
          const existing = await runtime.storage.inspect(asset.storageKey);
          if (existing) {
            assertStoredObject(asset, existing);
            resumedAssets += 1;
            continue;
          }
          await runtime.storage.putIfAbsent({
            storageKey: asset.storageKey,
            payload,
            contentType: asset.contentType,
          });
          const uploaded = await runtime.storage.inspect(asset.storageKey);
          if (!uploaded) {
            throw new Error(`Quarantine upload could not be read back: ${asset.assetId}.`);
          }
          assertStoredObject(asset, uploaded);
          uploadedAssets += 1;
        }
        const result = await runtime.repository.upsertDraftItem({
          bundleId: manifest.bundleId,
          manifestFingerprint: manifest.manifestFingerprint,
          item,
          assets: plannedItem.assets,
        });
        if (result.status === "created") createdItems += 1;
        else resumedItems += 1;
      } catch (error) {
        failures.push({
          importKey: plannedItem.importKey,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    await runtime.close?.();
  }
  return {
    mode: "APPLY",
    plan,
    uploadedAssets,
    resumedAssets,
    createdItems,
    resumedItems,
    failures,
  };
}
