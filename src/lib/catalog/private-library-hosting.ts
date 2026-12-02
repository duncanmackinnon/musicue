import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { PutCommandOptions } from "@vercel/blob";

import { productConfig } from "@/config/product";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  bulkPrivateLibraryDatabaseKeys,
  genericPrivateLibraryHints,
} from "@/lib/catalog/private-library-seed";
import {
  planProductionDraftBundle,
  type ProductionBundleOptions,
  type ProductionReadinessReport,
  verifyReviewedHybridRecreation,
} from "@/lib/catalog/private-library-production-bundle";
import {
  PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
  productionDraftSourceFingerprint,
} from "@/lib/catalog/publication";
import {
  reviewedCatalogueApprovalFingerprint,
  reviewedYouTubeCorpusFileSchema,
  type ReviewedYouTubeCorpusRecord,
} from "@/lib/catalog/youtube-corpus";
import { youtubeVideoMatchesSong } from "@/lib/catalog/youtube-association";

type ApprovedCatalogueReview = Extract<
  ReviewedYouTubeCorpusRecord,
  { decision: "APPROVED" }
>;

type VerifiedHybridRecreation = Awaited<
  ReturnType<typeof verifyReviewedHybridRecreation>
>;

export type HostedPrivateReadinessBlocker =
  ProductionReadinessReport["candidates"][number]["blockers"][number];

/**
 * These are unfinished follow-ups, not evidence that the catalogue or audio is
 * invalid. Hosted operator mode may stage them privately, while the ordinary
 * publication validator continues to block public use.
 */
export const HOSTED_PRIVATE_ALLOWED_READINESS_BLOCKERS = new Set<
  HostedPrivateReadinessBlocker
>([
  "MISSING_AUDIO_REVIEW",
  "STALE_AUDIO_REVIEW",
  "MISSING_RIGHTS_RECORD",
  "STALE_RIGHTS_RECORD",
  "RIGHTS_NOT_PUBLIC",
  "LIVE_YOUTUBE_REFRESH_REQUIRED",
  "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
  "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
]);

export type HostedPrivateSourceCandidate = {
  youtubeVideoId: string;
  catalogueApprovalFingerprint: string;
  sourceFingerprint: string;
  review: ApprovedCatalogueReview;
  recreation: Pick<VerifiedHybridRecreation, "artifactFingerprint" | "stems">;
  hints: ReturnType<typeof genericPrivateLibraryHints>;
  blockers: HostedPrivateReadinessBlocker[];
};

export type HostedPrivateLiveStatistics = {
  videoId: string;
  videoTitle: string;
  channelTitle: string;
  viewCount: bigint;
  fetchedAt: Date;
};

export type HostedPrivateCandidate = HostedPrivateSourceCandidate & {
  youtube: HostedPrivateLiveStatistics;
};

export type HostedPrivateAsset = {
  assetId: string;
  storageKey: string;
  sourcePath: string;
  contentType: "audio/wav";
  bytes: number;
  sha256: string;
  sampleRate: 44_100;
  frameCount: 1_058_400;
  durationMs: 24_000;
  waveformPeaks: number[];
  slot: number;
  role: "drums" | "bass" | "accompaniment" | "lead";
  label: string;
};

export type HostedPrivatePlanItem = {
  candidate: HostedPrivateCandidate;
  assets: HostedPrivateAsset[];
};

export type HostedPrivateLibraryPlan = {
  mode: "PLAN";
  authoritativeFullRun: boolean;
  planId: string;
  generatedAt: string;
  readinessSummary: ProductionReadinessReport["summary"];
  itemCount: number;
  assetCount: number;
  totalAudioBytes: number;
  items: HostedPrivatePlanItem[];
  invariants: {
    arrangementStatus: "PRIVATE";
    revisionSelectable: true;
    revisionPublishedAt: null;
    mediaStorageKind: "BLOB";
    mediaQuarantined: false;
    rightsStatus: "INTERNAL_TESTING";
    sourceFingerprintRetainsPublicHold: true;
  };
};

export type InspectedHostedPrivateObject = {
  bytes: number;
  sha256: string;
  contentType: string;
};

export interface HostedPrivateStorage {
  preflight(): Promise<void>;
  inspect(storageKey: string): Promise<InspectedHostedPrivateObject | null>;
  putIfAbsent(input: {
    storageKey: string;
    payload: Buffer;
    contentType: "audio/wav";
  }): Promise<void>;
}

export interface HostedPrivateRepository {
  preflight(): Promise<void>;
  upsertPrivateItem(
    item: HostedPrivatePlanItem,
  ): Promise<{ status: "created" | "resumed"; revisionId: string }>;
  reconcilePackAndSchedule(input: {
    eligibleRevisionIds: readonly string[];
    authoritativeFullRun: boolean;
  }): Promise<{ playableRevisions: number; scheduledChanges: number; retiredRevisions: number }>;
}

export type HostedPrivateRuntime = {
  storage: HostedPrivateStorage;
  repository: HostedPrivateRepository;
  close?: () => Promise<void>;
};

export type HostedPrivateApplyResult = {
  mode: "APPLY";
  plan: HostedPrivateLibraryPlan;
  uploadedAssets: number;
  resumedAssets: number;
  createdItems: number;
  resumedItems: number;
  playableRevisions: number;
  scheduledChanges: number;
  retiredRevisions: number;
  failures: Array<{ youtubeVideoId: string; message: string }>;
};

type Environment = Record<string, string | undefined>;

function looksLikePlaceholder(value: string): boolean {
  return /(?:replace-with|placeholder|example\.invalid|<|>|\.\.\.|paste|test-key)/iu.test(value);
}

export function assertHostedPrivatePlanEnvironment(environment: Environment): void {
  const apiKey = environment.YOUTUBE_API_KEY?.trim() ?? "";
  if (!/^AIza[A-Za-z0-9_-]{35}$/u.test(apiKey) || looksLikePlaceholder(apiKey)) {
    throw new Error(
      "Hosted private planning requires a standard YouTube Data API v3 YOUTUBE_API_KEY "
        + `(received ${apiKey.length} characters; placeholder=${looksLikePlaceholder(apiKey)}).`,
    );
  }
}

function parsePostgresUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return ["postgres:", "postgresql:"].includes(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

export function assertHostedPrivateApplyEnvironment(environment: Environment): void {
  assertHostedPrivatePlanEnvironment(environment);
  const required: Array<[string, string]> = [
    ["NODE_ENV", "production"],
    ["DATABASE_KIND", "postgresql"],
    ["MEDIA_STORAGE", "blob"],
    ["PRIVATE_LIBRARY_MODE", "false"],
    ["PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true"],
    ["VERCEL", "1"],
    ["VERCEL_ENV", "production"],
  ];
  for (const [name, expected] of required) {
    if (environment[name]?.trim().toLocaleLowerCase("en-US") !== expected) {
      throw new Error(`Hosted private apply requires ${name}=${expected}.`);
    }
  }

  const postgresUrl = environment.POSTGRES_URL?.trim();
  const databaseUrl = environment.DATABASE_URL?.trim();
  const selected = postgresUrl || databaseUrl;
  const parsed = parsePostgresUrl(selected);
  if (!selected || !parsed || looksLikePlaceholder(selected)) {
    throw new Error("Hosted private apply requires a non-placeholder PostgreSQL URL.");
  }
  if (postgresUrl && databaseUrl && postgresUrl !== databaseUrl) {
    throw new Error(
      "Hosted private apply refuses different POSTGRES_URL and DATABASE_URL values.",
    );
  }
  const host = parsed.hostname
    .toLocaleLowerCase("en-US")
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "");
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host.startsWith("127.")
    || host === "0.0.0.0"
    || host === "::1"
    || host === "::"
    || host.endsWith(".local")
  ) {
    throw new Error("Hosted private apply refuses a loopback or local PostgreSQL host.");
  }
  const sslModes = parsed.searchParams.getAll("sslmode");
  if (
    sslModes.length !== 1
    || !new Set(["require", "verify-ca", "verify-full"]).has(sslModes[0] ?? "")
  ) {
    throw new Error("Hosted private apply requires PostgreSQL TLS via sslmode=require or stronger.");
  }

  const blobToken = environment.BLOB_READ_WRITE_TOKEN?.trim() ?? "";
  const oidcToken = environment.VERCEL_OIDC_TOKEN?.trim();
  const storeId = environment.BLOB_STORE_ID?.trim();
  if ((!blobToken || looksLikePlaceholder(blobToken)) && !(oidcToken && storeId)) {
    throw new Error("Hosted private apply requires BLOB_READ_WRITE_TOKEN or Vercel OIDC with BLOB_STORE_ID.");
  }
  if (blobToken && (oidcToken || storeId)) {
    throw new Error(
      "Hosted private apply uses BLOB_READ_WRITE_TOKEN explicitly; remove OIDC Blob credentials from this profile.",
    );
  }
}

export function hostedPrivateCandidateIsEligible(
  candidate: ProductionReadinessReport["candidates"][number],
): boolean {
  if (!candidate.artifactFingerprint) return false;
  if (
    candidate.blockers.includes("AUDIO_REJECTED")
    || candidate.blockers.includes("STALE_CATALOGUE_EVIDENCE")
    || candidate.blockers.includes("INVALID_RECREATION")
  ) {
    return false;
  }
  return candidate.blockers.every((blocker) =>
    HOSTED_PRIVATE_ALLOWED_READINESS_BLOCKERS.has(blocker));
}

export function hostedPrivateBlobStorageKey(input: {
  artifactFingerprint: string;
  slot: number;
  stemSha256: string;
}): string {
  if (!/^[a-f\d]{64}$/u.test(input.artifactFingerprint)) {
    throw new Error("Hosted private storage requires an artifact SHA-256 fingerprint.");
  }
  if (!Number.isInteger(input.slot) || input.slot < 1 || input.slot > 6) {
    throw new Error("Hosted private storage requires a valid stem slot.");
  }
  if (!/^[a-f\d]{64}$/u.test(input.stemSha256)) {
    throw new Error("Hosted private storage requires a stem SHA-256 checksum.");
  }
  return `private/musicue-hosted-v1/${input.artifactFingerprint}/`
    + `${String(input.slot).padStart(2, "0")}-${input.stemSha256}.wav`;
}

export function hostedPrivateAssetId(storageKey: string): string {
  const digest = createHash("sha256")
    .update("musicue-hosted-private-asset-v1\0", "utf8")
    .update(storageKey, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `asset-${digest}`;
}

export function hostedPrivateBlobPutOptions(token?: string): PutCommandOptions {
  return {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: false,
    cacheControlMaxAge: 60,
    maximumSizeInBytes: productConfig.limits.maxStemBytes,
    // These workstation buffers are about 6 MiB. A single SDK PUT avoids
    // nesting multipart sessions beneath the four bounded asset workers.
    multipart: false,
    token,
  };
}

export function hostedPrivateSourceFingerprint(input: {
  artifactFingerprint: string;
  catalogueApprovalFingerprint: string;
  scoring: {
    base: number;
    extraStemPenalty: number;
    wrongGuessPenalty: number;
    defaultHintPenalty: number;
    minimumSolvedScore: number;
  };
  hints: ReadonlyArray<{
    position: number;
    type: string;
    content: string;
    penalty: number;
  }>;
  assets: ReadonlyArray<{
    slot: number;
    role: string;
    label: string;
    bytes: number;
    sha256: string;
    sampleRate: number;
    frameCount: number;
    durationMs: number;
  }>;
}): string {
  const gameplayFingerprint = createHash("sha256")
    .update("musicue-hosted-private-gameplay-definition-v1\0", "utf8")
    .update(JSON.stringify({
      artifactFingerprint: input.artifactFingerprint,
      catalogueApprovalFingerprint: input.catalogueApprovalFingerprint,
      scoring: input.scoring,
      hints: [...input.hints].sort((left, right) => left.position - right.position),
      assets: [...input.assets]
        .sort((left, right) => left.slot - right.slot)
        .map((asset) => ({
          slot: asset.slot,
          role: asset.role,
          label: asset.label,
          bytes: asset.bytes,
          sha256: asset.sha256,
          sampleRate: asset.sampleRate,
          frameCount: asset.frameCount,
          durationMs: asset.durationMs,
        })),
    }), "utf8")
    .digest("hex");
  return productionDraftSourceFingerprint({
    artifactFingerprint: gameplayFingerprint,
    catalogueApprovalFingerprint: input.catalogueApprovalFingerprint,
  });
}

export type HostedPrivateManagedRevision = {
  id: string;
  sourceFingerprint: string | null;
  selectable: boolean;
  arrangementStatus: string;
  arrangementPublicKey: string;
  youtubeVideoId: string | null;
  rightsStatus: string | null;
  releaseYear: number | null;
  normalizedArtist: string;
  normalizedTitle: string;
  youtubeViewsVerified: boolean;
  youtubeViewCount: bigint | null;
  stemCount: number;
  allStemsArePlayableBlobs: boolean;
};

export function planHostedPrivateRevisionReconciliation(input: {
  eligibleRevisionIds: readonly string[];
  retainedDailyRevisionIds?: readonly string[];
  authoritativeFullRun: boolean;
  candidates: readonly HostedPrivateManagedRevision[];
}): {
  playableRevisionIds: string[];
  omittedManagedRevisionIds: string[];
} {
  const managed = input.candidates.filter((candidate) => {
    if (
      !candidate.youtubeVideoId
      || !candidate.sourceFingerprint?.startsWith(PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX)
    ) return false;
    return candidate.arrangementPublicKey
      === bulkPrivateLibraryDatabaseKeys(candidate.youtubeVideoId).arrangementPublicKey;
  });
  const managedById = new Map(managed.map((candidate) => [candidate.id, candidate]));
  const successfulRevisionIds = [...new Set(input.eligibleRevisionIds)];
  const isPlayable = (candidate: HostedPrivateManagedRevision): boolean =>
    candidate.selectable
    && candidate.arrangementStatus === "PRIVATE"
    && candidate.rightsStatus === "INTERNAL_TESTING"
    && candidate.youtubeViewsVerified
    && candidate.youtubeViewCount !== null
    && candidate.stemCount >= productConfig.limits.minStems
    && candidate.allStemsArePlayableBlobs;
  for (const revisionId of successfulRevisionIds) {
    const candidate = managedById.get(revisionId);
    if (!candidate) {
      throw new Error(`Successful hosted revision is not importer-owned: ${revisionId}.`);
    }
    if (!isPlayable(candidate)) {
      throw new Error(`Successful hosted revision is not playable: ${revisionId}.`);
    }
  }
  if (!input.authoritativeFullRun) {
    const playableRevisionIds = managed
      .filter(isPlayable)
      .sort((left, right) =>
        (right.releaseYear ?? 0) - (left.releaseYear ?? 0)
        || ((right.youtubeViewCount ?? BigInt(0)) > (left.youtubeViewCount ?? BigInt(0))
          ? 1
          : (right.youtubeViewCount ?? BigInt(0)) < (left.youtubeViewCount ?? BigInt(0)) ? -1 : 0)
        || left.normalizedArtist.localeCompare(right.normalizedArtist)
        || left.normalizedTitle.localeCompare(right.normalizedTitle)
        || left.id.localeCompare(right.id))
      .map((candidate) => candidate.id);
    return { playableRevisionIds, omittedManagedRevisionIds: [] };
  }
  const retained = (input.retainedDailyRevisionIds ?? []).filter((id) => {
    const candidate = managedById.get(id);
    return candidate && isPlayable(candidate);
  });
  const eligible = new Set([...successfulRevisionIds, ...retained]);
  return {
    playableRevisionIds: [...eligible],
    omittedManagedRevisionIds: managed
      .filter((candidate) => !eligible.has(candidate.id))
      .map((candidate) => candidate.id),
  };
}

function compareLiveCandidates(
  left: HostedPrivateCandidate,
  right: HostedPrivateCandidate,
): number {
  return right.review.song.releaseYear - left.review.song.releaseYear
    || (right.youtube.viewCount > left.youtube.viewCount
      ? 1
      : right.youtube.viewCount < left.youtube.viewCount ? -1 : 0)
    || normalizeCatalogueText(left.review.song.artist)
      .localeCompare(normalizeCatalogueText(right.review.song.artist))
    || normalizeCatalogueText(left.review.song.title)
      .localeCompare(normalizeCatalogueText(right.review.song.title))
    || left.youtubeVideoId.localeCompare(right.youtubeVideoId);
}

export function orderHostedPrivateCandidates(
  candidates: readonly HostedPrivateCandidate[],
): HostedPrivateCandidate[] {
  return [...candidates].sort(compareLiveCandidates);
}

function planFingerprint(
  items: readonly HostedPrivatePlanItem[],
  authoritativeFullRun: boolean,
): string {
  return createHash("sha256")
    .update("musicue-hosted-private-plan-v1\0", "utf8")
    .update(authoritativeFullRun ? "full\0" : "partial\0", "utf8")
    .update(JSON.stringify(items.map(({ candidate, assets }) => ({
      youtubeVideoId: candidate.youtubeVideoId,
      catalogueApprovalFingerprint: candidate.catalogueApprovalFingerprint,
      sourceFingerprint: candidate.sourceFingerprint,
      artifactFingerprint: candidate.recreation.artifactFingerprint,
      viewCount: candidate.youtube.viewCount.toString(),
      videoTitle: candidate.youtube.videoTitle,
      fetchedAt: candidate.youtube.fetchedAt.toISOString(),
      assets: assets.map((asset) => ({
        assetId: asset.assetId,
        storageKey: asset.storageKey,
        bytes: asset.bytes,
        sha256: asset.sha256,
      })),
    }))), "utf8")
    .digest("hex");
}

function resolvedInputPath(
  options: ProductionBundleOptions,
  configured: string | undefined,
  fallback: string,
): string {
  return path.resolve(options.projectRoot ?? process.cwd(), configured ?? fallback);
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const result = new Array<R>(values.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      result[index] = await mapper(values[index]!);
    }
  });
  await Promise.all(workers);
  return result;
}

export async function planHostedPrivateLibrary(input: {
  bundleOptions?: ProductionBundleOptions;
  videoId?: string;
  limit?: number;
  fetchYouTubeStatistics: (
    videoId: string,
  ) => Promise<HostedPrivateLiveStatistics>;
}): Promise<HostedPrivateLibraryPlan> {
  const authoritativeFullRun = input.videoId === undefined && input.limit === undefined;
  const bundleOptions = input.bundleOptions ?? {};
  const readiness = await planProductionDraftBundle(bundleOptions);
  const reviewedPath = resolvedInputPath(
    bundleOptions,
    bundleOptions.reviewedPath,
    "var/private-library/reviewed.v1.json",
  );
  const recreationRoot = resolvedInputPath(
    bundleOptions,
    bundleOptions.recreationRoot,
    "var/private-library/recreations/hybrid",
  );
  const reviewed = reviewedYouTubeCorpusFileSchema.parse(
    JSON.parse(await readFile(reviewedPath, "utf8")) as unknown,
  );
  const reportById = new Map(
    readiness.report.candidates.map((candidate) => [candidate.youtubeVideoId, candidate]),
  );

  if (input.videoId) {
    const requested = reportById.get(input.videoId);
    if (!requested) throw new Error(`YouTube video ${input.videoId} is not in the inventory.`);
    if (!hostedPrivateCandidateIsEligible(requested)) {
      throw new Error(
        `${input.videoId} is not safe for hosted-private staging: `
          + `${requested.blockers.join(", ") || requested.detail || "unknown blocker"}.`,
      );
    }
  }

  const eligibleReports = readiness.report.candidates.filter((candidate) =>
    (!input.videoId || candidate.youtubeVideoId === input.videoId)
    && hostedPrivateCandidateIsEligible(candidate));
  const sourceCandidates = await mapWithConcurrency(eligibleReports, 2, async (candidate) => {
    const review = reviewed.records.find((record) =>
      record.decision === "APPROVED"
      && record.identity.videoId === candidate.youtubeVideoId);
    if (!review || review.decision !== "APPROVED") {
      throw new Error(`Current approved catalogue record disappeared for ${candidate.youtubeVideoId}.`);
    }
    const recreation = await verifyReviewedHybridRecreation(
      path.join(recreationRoot, candidate.youtubeVideoId),
    );
    if (recreation.artifactFingerprint !== candidate.artifactFingerprint) {
      throw new Error(`Verified recreation changed during planning for ${candidate.youtubeVideoId}.`);
    }
    const catalogueApprovalFingerprint = reviewedCatalogueApprovalFingerprint(review);
    const hints = genericPrivateLibraryHints(review.song);
    return {
      youtubeVideoId: candidate.youtubeVideoId,
      catalogueApprovalFingerprint,
      sourceFingerprint: hostedPrivateSourceFingerprint({
        artifactFingerprint: recreation.artifactFingerprint,
        catalogueApprovalFingerprint,
        scoring: productConfig.scoring,
        hints,
        assets: recreation.stems,
      }),
      review,
      recreation,
      hints,
      blockers: candidate.blockers,
    } satisfies HostedPrivateSourceCandidate;
  });

  // Every selected video is refreshed and identity-checked before a database
  // or Blob runtime can be created by the caller.
  const withLiveStatistics = await mapWithConcurrency(sourceCandidates, 5, async (candidate) => {
    const youtube = await input.fetchYouTubeStatistics(candidate.youtubeVideoId);
    if (youtube.videoId !== candidate.youtubeVideoId) {
      throw new Error(`YouTube returned the wrong video identity for ${candidate.youtubeVideoId}.`);
    }
    if (youtube.videoTitle !== candidate.review.identity.videoTitle) {
      throw new Error(
        `YouTube title changed after catalogue review for ${candidate.youtubeVideoId}; refresh and reapprove catalogue evidence.`,
      );
    }
    if (!youtubeVideoMatchesSong({
      songTitles: [candidate.review.song.title, ...candidate.review.song.titleAliases],
      artistNames: [candidate.review.song.artist, ...candidate.review.song.artistAliases],
      videoTitle: youtube.videoTitle,
      channelTitle: youtube.channelTitle,
    })) {
      throw new Error(
        `Current YouTube metadata does not match ${candidate.review.song.title} by ${candidate.review.song.artist}.`,
      );
    }
    return { ...candidate, youtube } satisfies HostedPrivateCandidate;
  });
  const selected = orderHostedPrivateCandidates(withLiveStatistics)
    .slice(0, input.limit ?? Number.POSITIVE_INFINITY);
  return createHostedPrivateLibraryPlan(selected, authoritativeFullRun, readiness.report.summary);
}

export function createHostedPrivateLibraryPlan(
  selected: readonly HostedPrivateCandidate[],
  authoritativeFullRun: boolean,
  readinessSummary: ProductionReadinessReport["summary"],
): HostedPrivateLibraryPlan {
  if (selected.length === 0) {
    throw new Error("No catalogue-current, recreation-valid hosted-private candidates are available.");
  }
  const items = selected.map((candidate) => ({
    candidate,
    assets: candidate.recreation.stems.map((stem) => {
      const storageKey = hostedPrivateBlobStorageKey({
        artifactFingerprint: candidate.recreation.artifactFingerprint,
        slot: stem.slot,
        stemSha256: stem.sha256,
      });
      return {
        assetId: hostedPrivateAssetId(storageKey),
        storageKey,
        sourcePath: stem.sourcePath,
        contentType: "audio/wav",
        bytes: stem.bytes,
        sha256: stem.sha256,
        sampleRate: stem.sampleRate,
        frameCount: stem.frameCount,
        durationMs: stem.durationMs,
        waveformPeaks: stem.waveformPeaks,
        slot: stem.slot,
        role: stem.role,
        label: stem.label,
      } satisfies HostedPrivateAsset;
    }),
  }));
  const seenSlugs = new Set<string>();
  const seenKeys = new Set<string>();
  for (const item of items) {
    if (seenSlugs.has(item.candidate.review.song.slug)) {
      throw new Error(`Hosted-private plan contains duplicate song slug ${item.candidate.review.song.slug}.`);
    }
    seenSlugs.add(item.candidate.review.song.slug);
    for (const asset of item.assets) {
      if (seenKeys.has(asset.storageKey)) {
        throw new Error("Hosted-private plan contains a duplicate Blob storage key.");
      }
      seenKeys.add(asset.storageKey);
    }
  }
  return {
    mode: "PLAN",
    authoritativeFullRun,
    planId: planFingerprint(items, authoritativeFullRun),
    generatedAt: new Date().toISOString(),
    readinessSummary,
    itemCount: items.length,
    assetCount: items.reduce((sum, item) => sum + item.assets.length, 0),
    totalAudioBytes: items.reduce(
      (sum, item) => sum + item.assets.reduce((assetSum, asset) => assetSum + asset.bytes, 0),
      0,
    ),
    items,
    invariants: {
      arrangementStatus: "PRIVATE",
      revisionSelectable: true,
      revisionPublishedAt: null,
      mediaStorageKind: "BLOB",
      mediaQuarantined: false,
      rightsStatus: "INTERNAL_TESTING",
      sourceFingerprintRetainsPublicHold: true,
    },
  };
}

function sha256(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function assertStoredAsset(
  asset: HostedPrivateAsset,
  stored: InspectedHostedPrivateObject,
): void {
  if (
    stored.bytes !== asset.bytes
    || stored.sha256 !== asset.sha256
    || stored.contentType !== asset.contentType
  ) {
    throw new Error(`Existing private Blob does not match asset ${asset.assetId}.`);
  }
}

const HOSTED_PRIVATE_ASSET_CONCURRENCY = 4;

async function applyHostedPrivateAsset(
  storage: HostedPrivateStorage,
  asset: HostedPrivateAsset,
): Promise<"uploaded" | "resumed"> {
  const payload = await readFile(asset.sourcePath);
  if (payload.byteLength !== asset.bytes || sha256(payload) !== asset.sha256) {
    throw new Error(`Verified recreation WAV changed before upload: ${asset.assetId}.`);
  }
  const existing = await storage.inspect(asset.storageKey);
  if (existing) {
    assertStoredAsset(asset, existing);
    return "resumed";
  }
  try {
    await storage.putIfAbsent({
      storageKey: asset.storageKey,
      payload,
      contentType: asset.contentType,
    });
  } catch (error) {
    // A concurrent identical run may have won the create-if-absent race.
    // Accept it only after a complete content verification.
    const raced = await storage.inspect(asset.storageKey);
    if (!raced) throw error;
    assertStoredAsset(asset, raced);
    return "resumed";
  }
  const uploaded = await storage.inspect(asset.storageKey);
  if (!uploaded) throw new Error(`Private Blob upload disappeared: ${asset.assetId}.`);
  assertStoredAsset(asset, uploaded);
  return "uploaded";
}

export async function applyHostedPrivateLibrary(input: {
  plan: HostedPrivateLibraryPlan;
  environment?: Environment;
  createRuntime: () => Promise<HostedPrivateRuntime>;
}): Promise<HostedPrivateApplyResult> {
  assertHostedPrivateApplyEnvironment(input.environment ?? process.env);
  const runtime = await input.createRuntime();
  let uploadedAssets = 0;
  let resumedAssets = 0;
  let createdItems = 0;
  let resumedItems = 0;
  let playableRevisions = 0;
  let scheduledChanges = 0;
  let retiredRevisions = 0;
  const eligibleRevisionIds: string[] = [];
  const failures: HostedPrivateApplyResult["failures"] = [];
  try {
    // Check both remote dependencies before the first mutation. YouTube was
    // already refreshed for every plan item before this runtime was created.
    await runtime.repository.preflight();
    await runtime.storage.preflight();
    for (const item of input.plan.items) {
      try {
        // Finish every bounded worker before deciding the item outcome. A failed
        // WAV never permits the database row, while successful sibling uploads
        // remain accurately counted and are verified as resumable next time.
        const outcomes = await mapWithConcurrency(
          item.assets,
          HOSTED_PRIVATE_ASSET_CONCURRENCY,
          async (asset) => {
            try {
              return {
                status: await applyHostedPrivateAsset(runtime.storage, asset),
                error: null,
              } as const;
            } catch (error) {
              return { status: null, error } as const;
            }
          },
        );
        for (const outcome of outcomes) {
          if (outcome.status === "uploaded") uploadedAssets += 1;
          if (outcome.status === "resumed") resumedAssets += 1;
        }
        const failedAsset = outcomes.find((outcome) => outcome.error !== null);
        if (failedAsset?.error) throw failedAsset.error;
        const result = await runtime.repository.upsertPrivateItem(item);
        eligibleRevisionIds.push(result.revisionId);
        if (result.status === "created") createdItems += 1;
        else resumedItems += 1;
      } catch (error) {
        failures.push({
          youtubeVideoId: item.candidate.youtubeVideoId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const reconciliation = await runtime.repository.reconcilePackAndSchedule({
      eligibleRevisionIds,
      // Filtered runs and incomplete full runs are additive. Only a clean,
      // unfiltered inventory pass is authoritative enough to retire omissions.
      authoritativeFullRun: input.plan.authoritativeFullRun && failures.length === 0,
    });
    playableRevisions = reconciliation.playableRevisions;
    scheduledChanges = reconciliation.scheduledChanges;
    retiredRevisions = reconciliation.retiredRevisions;
  } finally {
    await runtime.close?.();
  }
  return {
    mode: "APPLY",
    plan: input.plan,
    uploadedAssets,
    resumedAssets,
    createdItems,
    resumedItems,
    playableRevisions,
    scheduledChanges,
    retiredRevisions,
    failures,
  };
}
