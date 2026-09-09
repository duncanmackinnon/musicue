import "server-only";

import { createHash } from "node:crypto";
import { access, lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter } from "node:path";
import path from "node:path";

import { productConfig } from "@/config/product";
import { PRIVATE_LIBRARY_SONGS } from "@/data/private-library";
import {
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
  PRIVATE_AUDIO_SOURCE_EXTENSIONS,
} from "@/lib/catalog/private-audio-contract";
import {
  privateLibraryIdentitySuggestionsSchema,
  type PrivateLibraryIdentitySuggestions,
} from "@/lib/catalog/private-library-identity-suggestions";
import { isAutomaticExactPrivateLibraryReview } from "@/lib/catalog/private-library-auto-review";
import { catalogueReviewEvidenceStatus } from "@/lib/catalog/private-library-review-evidence";
import {
  privateLibraryInventorySchema,
  type PrivateLibraryInventory,
} from "@/lib/catalog/private-library-inventory";
import {
  privateLibraryMusicBrainzEvidenceSchema,
  type PrivateLibraryMusicBrainzEvidence,
} from "@/lib/catalog/private-library-musicbrainz-evidence";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  bulkPrivateLibraryRevisionFingerprint,
  planBulkPrivateLibrarySeed,
} from "@/lib/catalog/private-library-seed";
import { privateLibraryIgnoreViewThresholdsEnabled } from "@/lib/catalog/private-library-local-policy";
import {
  privateLibrarySeparationCheckpointSchema,
  privateLibrarySeparationInputFingerprint,
  type PrivateLibrarySeparationCheckpoint,
} from "@/lib/catalog/private-library-separation";
import {
  discoveredYouTubeCorpusSnapshotSchema,
  reviewedYouTubeCorpusFileSchema,
  reviewMatchesCandidateIdentity,
  YOUTUBE_CORPUS_RETENTION_MS,
  type ReviewedYouTubeCorpusFile,
} from "@/lib/catalog/youtube-corpus";
import {
  privateLibraryYouTubeEvidenceSchema,
  standardGoogleApiKeyPattern,
  type PrivateLibraryYouTubeEvidence,
} from "@/lib/server/private-library-youtube-evidence";
import { privateLibraryModeEnabled } from "@/lib/server/publication-access";
import { inspectPcmWav } from "@/lib/server/wav";

type SQLiteStatement = {
  all(): unknown[];
  get(): unknown;
};

type SQLiteDatabase = {
  close(): void;
  prepare(source: string): SQLiteStatement;
};

const { DatabaseSync: NodeSqliteDatabase } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (
    fileName: string,
    options: { readOnly: boolean },
  ) => SQLiteDatabase;
};

export type ContentReadinessStatus = "READY" | "PARTIAL" | "BLOCKED" | "LEGACY" | "INFO";

export type ContentReadinessStage = {
  id:
    | "youtube-corpus-pull"
    | "youtube-corpus-import"
    | "private-audio-generation"
    | "private-library-seed"
    | "private-library-playback"
    | "fixture-audio";
  status: ContentReadinessStatus;
  summary: string;
  details: string[];
  nextCommand: string | null;
};

export type ContentDatabaseInventory = {
  path: string;
  songs: number;
  privateArrangements: number;
  publishedArrangements: number;
  publishedDailyPuzzles: number;
  mediaAssetsV1: number;
  mediaAssetsV2: number;
  corpusCandidates: number;
  corpusDataApiCandidates: number;
  corpusLegacyCandidates: number;
  corpusPendingCandidates: number;
  bulkPrivateSongs: number;
  bulkPrivateArrangements: number;
  bulkPrivateSelectableRevisions: number;
  bulkPrivateCheckpointBoundRevisions: number;
  bulkPrivatePackItems: number;
};

export type ContentReadinessReport = {
  offline: true;
  networkRequestsMade: 0;
  overall: "READY" | "PARTIAL" | "BLOCKED";
  stages: ContentReadinessStage[];
  inventory: ContentDatabaseInventory | null;
  inventoryError: string | null;
  facts: {
    youtubeApiKeyPresent: boolean;
    youtubeApiKeyValidShape: boolean;
    privateLibraryModeEnabled: boolean;
    privateLibraryIgnoreViewThresholdsEnabled: boolean;
    sourceRoot: string;
    sourceFilesReady: number;
    sourceFilesRequired: number;
    missingSourceSlugs: string[];
    ambiguousSourceSlugs: string[];
    corpusPath: string;
    corpusCandidateCount: number;
    corpusKind:
      | "MISSING"
      | "CURRENT_DATA_API"
      | "LEGACY_DATA_API_CORPUS"
      | "LEGACY_WATCH_PAGE"
      | "INVALID";
    manifestPath: string;
    manifestKind:
      | "MISSING"
      | "CURRENT_V2"
      | "LEGACY_FIXED_FIVE_V2"
      | "LEGACY_MIDI_V1"
      | "INVALID";
    bulkInventoryPath: string;
    bulkInventoryKind: "MISSING" | "CURRENT" | "INVALID";
    bulkInventoryCount: number;
    bulkYouTubeEvidencePath: string;
    bulkYouTubeEvidenceKind: "MISSING" | "CURRENT" | "STALE" | "UNBOUND" | "INVALID";
    bulkYouTubeEvidenceCount: number;
    bulkReleaseEvidencePath: string;
    bulkReleaseEvidenceKind: "MISSING" | "CURRENT" | "UNBOUND" | "INVALID";
    bulkReleaseEvidenceBound: boolean;
    bulkReleaseEvidenceMatchedCount: number;
    bulkReviewedPath: string;
    bulkReviewedKind: "MISSING" | "CURRENT" | "UNBOUND" | "INVALID";
    bulkReviewedApprovedCount: number;
    bulkReviewedResolvedCount: number;
    bulkReviewedUnresolvedCount: number;
    bulkCheckpointRoot: string;
    bulkCheckpointKind: "MISSING" | "CURRENT" | "PARTIAL" | "INVALID";
    bulkCheckpointCount: number;
    bulkSeedableCount: number;
    ffmpegAvailable: boolean;
    ffprobeAvailable: boolean;
    separatorRunnerAvailable: boolean;
  };
};

type ReadinessOptions = {
  cwd?: string;
  environment?: NodeJS.ProcessEnv;
  now?: Date;
  corpusPath?: string;
  bulkInventoryPath?: string;
  bulkYouTubeEvidencePath?: string;
  bulkIdentitySuggestionsPath?: string;
  bulkReleaseEvidencePath?: string;
  bulkReviewedPath?: string;
  toolAvailability?: {
    ffmpeg: boolean;
    ffprobe: boolean;
    separator: boolean;
  };
};

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const existingFile = async (filePath: string): Promise<boolean> => {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
};

const readJson = async (filePath: string): Promise<unknown> =>
  JSON.parse(await readFile(filePath, "utf8")) as unknown;

const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

type BulkArtifactKind = "MISSING" | "CURRENT" | "STALE" | "UNBOUND" | "INVALID";

type BulkReadiness = {
  inventory: {
    path: string;
    kind: Extract<BulkArtifactKind, "MISSING" | "CURRENT" | "INVALID">;
    value: PrivateLibraryInventory | null;
    sha256: string | null;
    sourceRoot: string;
    sourceFilesReady: number;
    missingSources: string[];
    details: string[];
  };
  youtubeEvidence: {
    path: string;
    kind: BulkArtifactKind;
    value: PrivateLibraryYouTubeEvidence | null;
    sha256: string | null;
    available: number;
    fresh: number;
    details: string[];
  };
  releaseEvidence: {
    path: string;
    kind: Extract<BulkArtifactKind, "MISSING" | "CURRENT" | "UNBOUND" | "INVALID">;
    value: PrivateLibraryMusicBrainzEvidence | null;
    matched: number;
    details: string[];
  };
  reviewed: {
    path: string;
    kind: Extract<BulkArtifactKind, "MISSING" | "CURRENT" | "UNBOUND" | "INVALID">;
    value: ReviewedYouTubeCorpusFile | null;
    approved: number;
    currentApproved: number;
    currentResolved: number;
    unresolved: number;
    details: string[];
  };
  checkpoints: {
    root: string;
    kind: "MISSING" | "CURRENT" | "PARTIAL" | "INVALID";
    current: PrivateLibrarySeparationCheckpoint[];
    fileCount: number;
    invalidCount: number;
    details: string[];
  };
  identitySuggestionsReady: boolean;
  seedableCount: number;
  seedableRevisionBindings: Array<{
    youtubeVideoId: string;
    sourceFingerprint: string;
    checkpoint: PrivateLibrarySeparationCheckpoint;
  }>;
};

function safeProjectRelativePath(cwd: string, relativePath: string): string | null {
  if (!relativePath || path.isAbsolute(relativePath)) return null;
  const normalized = relativePath.replaceAll("\\", "/");
  if (normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    return null;
  }
  const resolved = path.resolve(cwd, ...normalized.split("/"));
  return resolved.startsWith(`${cwd}${path.sep}`) ? resolved : null;
}

function inventorySourcesMatch(
  left: PrivateLibraryInventory["entries"][number]["source"],
  right: PrivateLibraryInventory["entries"][number]["source"],
): boolean {
  return left.relativePath === right.relativePath
    && left.sha256 === right.sha256
    && left.bytes === right.bytes
    && left.extension === right.extension
    && left.sampleRateHz === right.sampleRateHz
    && left.channels === right.channels
    && Math.abs(left.durationSeconds - right.durationSeconds) < 0.000_001
    && Math.abs(left.excerptStartSeconds - right.excerptStartSeconds) < 1 / 44_100;
}

async function jsonFilesRecursively(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await jsonFilesRecursively(entryPath));
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".json") {
      files.push(entryPath);
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function currentSeparationSettings(environment: NodeJS.ProcessEnv) {
  const segmentSeconds = Number(environment.MUSICUE_DEMUCS_SEGMENT ?? 6);
  const overlap = Number(environment.MUSICUE_DEMUCS_OVERLAP ?? 0.25);
  const shifts = Number(environment.MUSICUE_DEMUCS_SHIFTS ?? 1);
  const contextSeconds = Number(environment.MUSICUE_DEMUCS_CONTEXT ?? 4);
  if (
    !Number.isFinite(segmentSeconds) || segmentSeconds <= 0
    || !Number.isFinite(overlap) || overlap < 0 || overlap >= 1
    || !Number.isInteger(shifts) || shifts < 0
    || !Number.isFinite(contextSeconds) || contextSeconds < 0
  ) {
    return null;
  }
  return {
    generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
    durationSeconds: 24,
    sampleRate: 44_100,
    model: environment.MUSICUE_DEMUCS_MODEL?.trim() || "htdemucs_ft",
    device: environment.MUSICUE_DEMUCS_DEVICE?.trim() || "auto",
    segmentSeconds,
    overlap,
    shifts,
    contextSeconds,
    roles: ["drums", "bass", "other", "vocals"] as const,
  };
}

function evidenceIsFresh(fetchedAt: string, now: Date): boolean {
  const fetchedAtMs = Date.parse(fetchedAt);
  return Number.isFinite(fetchedAtMs)
    && fetchedAtMs <= now.valueOf() + 5 * 60 * 1_000
    && now.valueOf() - fetchedAtMs <= YOUTUBE_CORPUS_RETENTION_MS;
}

function normalizedOptional(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : normalizeCatalogueText(value);
}

function approvedReviewMatchesSelectedEvidence(input: {
  review: ReviewedYouTubeCorpusFile["records"][number];
  inventoryEntry: PrivateLibraryInventory["entries"][number] | undefined;
  suggestion: PrivateLibraryIdentitySuggestions["entries"][number] | undefined;
  releaseEvidence: PrivateLibraryMusicBrainzEvidence["entries"][number] | undefined;
}): boolean {
  const review = input.review;
  if (review.decision !== "APPROVED") return true;
  if (!isAutomaticExactPrivateLibraryReview(review)) {
    return catalogueReviewEvidenceStatus({
      review,
      inventoryEntry: input.inventoryEntry,
      suggestionEntry: input.suggestion,
      releaseEvidenceEntry: input.releaseEvidence,
    }).current;
  }
  const suggestion = input.suggestion;
  const releaseEvidence = input.releaseEvidence;
  if (
    !suggestion
    || !releaseEvidence
  ) return false;
  const matchingReleases = releaseEvidence.matches.filter((match) =>
    normalizeCatalogueText(match.title) === normalizeCatalogueText(review.song.title)
    && normalizeCatalogueText(match.artistCredit) === normalizeCatalogueText(review.song.artist)
    && match.firstReleaseYear === review.song.releaseYear
    && match.evidenceUrl === review.song.releaseYearEvidenceUrl
    && match.releaseGroupIds.length > 0);
  const matchingApple = suggestion.candidates.filter((candidate) => {
    const apple = candidate.apple;
    return normalizeCatalogueText(apple.trackName) === normalizeCatalogueText(review.song.title)
      && normalizeCatalogueText(apple.artistName) === normalizeCatalogueText(review.song.artist)
      && normalizedOptional(apple.collectionName) === normalizedOptional(review.song.album)
      && apple.primaryGenreName !== null
      && review.song.genres.some((genre) =>
        normalizeCatalogueText(genre) === normalizeCatalogueText(apple.primaryGenreName as string));
  });
  if (matchingReleases.length !== 1 || matchingApple.length === 0) return false;
  if (
    releaseEvidence.status !== "MATCHED"
    || releaseEvidence.appleIdentity === null
    || releaseEvidence.selectedRecordingId === null
  ) return false;
  const selectedRelease = matchingReleases[0]!;
  const selectedApple = matchingApple.filter((candidate) =>
    candidate.apple.trackId === releaseEvidence.appleIdentity?.trackId
    && candidate.confidence === "HIGH"
    && candidate.exactAgreement.sourceFilename.title
    && candidate.exactAgreement.sourceFilename.artist
    && candidate.exactAgreement.youtubeVideoTitle?.title === true
    && candidate.exactAgreement.youtubeVideoTitle.artist);
  if (
    selectedApple.length !== 1
    || selectedRelease.recordingId !== releaseEvidence.selectedRecordingId
  ) return false;
  const apple = selectedApple[0]!.apple;
  return releaseEvidence.appleIdentity.title === apple.trackName
    && releaseEvidence.appleIdentity.artist === apple.artistName
    && review.song.releaseYear === Number(apple.releaseDate.slice(0, 4));
}

async function currentCheckpointAsset(input: {
  mediaRoot: string;
  canonicalMediaRoot: string;
  stem: PrivateLibrarySeparationCheckpoint["arrangement"]["stems"][number];
}): Promise<boolean> {
  const { mediaRoot, canonicalMediaRoot, stem } = input;
  if (
    stem.storageKey !== `private/${stem.relativePath}`
    || path.posix.basename(stem.storageKey) !== stem.fileName
    || !stem.storageKey.startsWith(`private/v${PRIVATE_AUDIO_GENERATOR_VERSION}/`)
  ) return false;
  const assetPath = path.resolve(mediaRoot, ...stem.storageKey.split("/"));
  if (!assetPath.startsWith(`${mediaRoot}${path.sep}`)) return false;
  try {
    const [assetStat, canonicalAsset, payload] = await Promise.all([
      lstat(assetPath),
      realpath(assetPath),
      readFile(assetPath),
    ]);
    const canonicalRelative = path.relative(canonicalMediaRoot, canonicalAsset);
    if (
      !assetStat.isFile()
      || assetStat.isSymbolicLink()
      || !canonicalRelative
      || canonicalRelative === ".."
      || canonicalRelative.startsWith(`..${path.sep}`)
      || path.isAbsolute(canonicalRelative)
      || payload.byteLength !== stem.bytes
      || payload.byteLength > productConfig.limits.maxStemBytes
    ) return false;
    const inspected = inspectPcmWav(payload);
    return inspected.checksumSha256 === stem.sha256
      && inspected.sampleRate === stem.sampleRate
      && inspected.channels === stem.channels
      && inspected.bitsPerSample === stem.bitsPerSample
      && inspected.frameCount === stem.frameCount
      && inspected.durationMs === Math.round(stem.durationSeconds * 1_000);
  } catch {
    return false;
  }
}

async function inspectBulkReadiness(input: {
  cwd: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
  mediaRoot: string | null;
  inventoryPath: string;
  youtubeEvidencePath: string;
  identitySuggestionsPath: string;
  releaseEvidencePath: string;
  reviewedPath: string;
}): Promise<BulkReadiness> {
  const inventoryResult: BulkReadiness["inventory"] = {
    path: input.inventoryPath,
    kind: "MISSING",
    value: null,
    sha256: null,
    sourceRoot: path.resolve(
      input.cwd,
      input.environment.PRIVATE_LIBRARY_SOURCE_ROOT ?? "var/source-audio/private",
    ),
    sourceFilesReady: 0,
    missingSources: [],
    details: ["No bulk inventory.v1.json exists."],
  };
  if (await existingFile(input.inventoryPath)) {
    try {
      const bytes = await readFile(input.inventoryPath);
      const parsed = privateLibraryInventorySchema.parse(
        JSON.parse(bytes.toString("utf8")) as unknown,
      );
      const sourceRoot = safeProjectRelativePath(input.cwd, parsed.sourceRoot);
      if (!sourceRoot) throw new Error("The inventory source root is not project-relative.");
      const canonicalSourceRoot = await realpath(sourceRoot).catch(() => null);
      const missingSources: string[] = [];
      let sourceFilesReady = 0;
      for (const entry of parsed.entries) {
        const sourcePath = safeMappedSourcePath(sourceRoot, entry.source.relativePath);
        if (!sourcePath || !canonicalSourceRoot) {
          missingSources.push(entry.youtubeVideoId);
          continue;
        }
        try {
          const [sourceStat, canonicalSource, payload] = await Promise.all([
            lstat(sourcePath),
            realpath(sourcePath),
            readFile(sourcePath),
          ]);
          const canonicalRelative = path.relative(canonicalSourceRoot, canonicalSource);
          if (
            sourceStat.isFile()
            && !sourceStat.isSymbolicLink()
            && canonicalRelative
            && canonicalRelative !== ".."
            && !canonicalRelative.startsWith(`..${path.sep}`)
            && !path.isAbsolute(canonicalRelative)
            && payload.byteLength === entry.source.bytes
            && sha256(payload) === entry.source.sha256
          ) sourceFilesReady += 1;
          else missingSources.push(entry.youtubeVideoId);
        } catch {
          missingSources.push(entry.youtubeVideoId);
        }
      }
      Object.assign(inventoryResult, {
        kind: "CURRENT" as const,
        value: parsed,
        sha256: sha256(bytes),
        sourceRoot,
        sourceFilesReady,
        missingSources,
        details: [
          `${parsed.entries.length} source recording(s) are inventoried by exact YouTube video ID.`,
          `${sourceFilesReady}/${parsed.entries.length} inventoried source file(s) still match the recorded byte length and SHA-256 digest.`,
          ...(missingSources.length > 0
            ? [`${missingSources.length} inventoried source file(s) are missing, unsafe, or changed content.`]
            : []),
        ],
      });
    } catch (error) {
      Object.assign(inventoryResult, {
        kind: "INVALID" as const,
        details: [
          `inventory.v1.json is invalid: ${error instanceof Error ? error.message : "unknown error"}`,
        ],
      });
    }
  }

  const evidenceResult: BulkReadiness["youtubeEvidence"] = {
    path: input.youtubeEvidencePath,
    kind: "MISSING",
    value: null,
    sha256: null,
    available: 0,
    fresh: 0,
    details: ["No bulk youtube.v1.json evidence exists."],
  };
  if (await existingFile(input.youtubeEvidencePath)) {
    try {
      const evidenceBytes = await readFile(input.youtubeEvidencePath);
      const parsed = privateLibraryYouTubeEvidenceSchema.parse(
        JSON.parse(evidenceBytes.toString("utf8")) as unknown,
      );
      const inventory = inventoryResult.value;
      const inventoryEntries = new Map(
        inventory?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
      );
      const bound = Boolean(
        inventory
        && inventoryResult.sha256 === parsed.inventorySha256
        && parsed.sourceRoot === inventory.sourceRoot
        && parsed.entries.length === inventory.entries.length
        && parsed.entries.every((entry) => {
          const inventoried = inventoryEntries.get(entry.youtubeVideoId);
          return inventoried && inventorySourcesMatch(inventoried.source, entry.source);
        }),
      );
      const availableEntries = parsed.entries.filter((entry) => entry.youtube !== null);
      const freshEntries = availableEntries.filter((entry) =>
        entry.youtube && evidenceIsFresh(entry.youtube.fetchedAt, input.now));
      const stale = availableEntries.length - freshEntries.length;
      Object.assign(evidenceResult, {
        kind: !bound ? "UNBOUND" as const
          : availableEntries.length > 0 && freshEntries.length === 0 ? "STALE" as const
            : "CURRENT" as const,
        value: parsed,
        sha256: sha256(evidenceBytes),
        available: availableEntries.length,
        fresh: freshEntries.length,
        details: [
          `${availableEntries.length}/${parsed.entries.length} inventoried video(s) have allowlisted YouTube Data API v3 evidence.`,
          ...(bound ? ["The evidence is bound to the exact inventory file hash."]
            : ["The evidence is not bound to the current inventory file."]),
          ...(stale > 0 ? [`${stale} evidence record(s) reached the 30-day refresh deadline.`] : []),
        ],
      });
    } catch (error) {
      Object.assign(evidenceResult, {
        kind: "INVALID" as const,
        details: [
          `youtube.v1.json is invalid: ${error instanceof Error ? error.message : "unknown error"}`,
        ],
      });
    }
  }

  let identitySuggestions: PrivateLibraryIdentitySuggestions | null = null;
  let identitySuggestionsSha256: string | null = null;
  let identitySuggestionsBound = false;
  if (await existingFile(input.identitySuggestionsPath)) {
    try {
      const suggestionBytes = await readFile(input.identitySuggestionsPath);
      identitySuggestions = privateLibraryIdentitySuggestionsSchema.parse(
        JSON.parse(suggestionBytes.toString("utf8")) as unknown,
      );
      identitySuggestionsSha256 = sha256(suggestionBytes);
      identitySuggestionsBound = Boolean(
        inventoryResult.sha256
        && evidenceResult.sha256
        && identitySuggestions.inventorySha256 === inventoryResult.sha256
        && identitySuggestions.youtubeEvidenceSha256 === evidenceResult.sha256,
      );
    } catch {
      identitySuggestions = null;
      identitySuggestionsSha256 = null;
      identitySuggestionsBound = false;
    }
  }

  const releaseEvidenceResult: BulkReadiness["releaseEvidence"] = {
    path: input.releaseEvidencePath,
    kind: "MISSING",
    value: null,
    matched: 0,
    details: ["No bulk release-evidence.v1.json exists."],
  };
  if (await existingFile(input.releaseEvidencePath)) {
    try {
      const parsed = privateLibraryMusicBrainzEvidenceSchema.parse(
        await readJson(input.releaseEvidencePath),
      );
      const inventoryIds = new Set(
        inventoryResult.value?.entries.map((entry) => entry.youtubeVideoId) ?? [],
      );
      const suggestionsById = new Map(
        identitySuggestions?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
      );
      const bound = Boolean(
        inventoryResult.sha256
        && evidenceResult.sha256
        && identitySuggestionsSha256
        && identitySuggestionsBound
        && parsed.inventorySha256 === inventoryResult.sha256
        && parsed.youtubeEvidenceSha256 === evidenceResult.sha256
        && parsed.identitySuggestionsSha256 === identitySuggestionsSha256
        && parsed.entries.length === inventoryIds.size
        && parsed.entries.every((entry) => {
          const suggestion = suggestionsById.get(entry.youtubeVideoId);
          return inventoryIds.has(entry.youtubeVideoId)
            && suggestion !== undefined
            && entry.sourceSha256 === suggestion.sourceSha256
            && entry.youtubeApprovalFingerprint === suggestion.youtubeApprovalFingerprint;
        }),
      );
      Object.assign(releaseEvidenceResult, {
        kind: bound ? "CURRENT" as const : "UNBOUND" as const,
        value: parsed,
        matched: parsed.summary.matched,
        details: [
          `${parsed.summary.matched}/${parsed.summary.files} inventoried track(s) have one exact MusicBrainz original-release match.`,
          bound
            ? "Release evidence is hash-bound to the current inventory, YouTube evidence, and Apple identity suggestions."
            : "Release evidence is not bound to all current inventory, YouTube, and Apple suggestion inputs.",
          ...(parsed.summary.ambiguous > 0
            ? [`${parsed.summary.ambiguous} release match(es) are ambiguous and remain excluded.`]
            : []),
          ...(parsed.summary.incomplete > 0
            ? [`${parsed.summary.incomplete} exact match(es) lack required original-release evidence.`]
            : []),
        ],
      });
    } catch (error) {
      Object.assign(releaseEvidenceResult, {
        kind: "INVALID" as const,
        details: [
          `release-evidence.v1.json is invalid: ${error instanceof Error ? error.message : "unknown error"}`,
        ],
      });
    }
  }

  const reviewedResult: BulkReadiness["reviewed"] = {
    path: input.reviewedPath,
    kind: "MISSING",
    value: null,
    approved: 0,
    currentApproved: 0,
    currentResolved: 0,
    unresolved: inventoryResult.value?.entries.length ?? 0,
    details: ["No bulk reviewed.v1.json exists."],
  };
  if (await existingFile(input.reviewedPath)) {
    try {
      const parsed = reviewedYouTubeCorpusFileSchema.parse(await readJson(input.reviewedPath));
      const evidenceById = new Map(
        evidenceResult.value?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
      );
      const inventoryIds = new Set(
        inventoryResult.value?.entries.map((entry) => entry.youtubeVideoId) ?? [],
      );
      const releaseEvidenceById = new Map(
        releaseEvidenceResult.value?.entries.map((entry) => [entry.youtubeVideoId, entry] as const)
          ?? [],
      );
      const suggestionsById = new Map(
        identitySuggestions?.entries.map((entry) => [entry.youtubeVideoId, entry] as const) ?? [],
      );
      const evidenceCanBindReviews = evidenceResult.kind === "CURRENT"
        || evidenceResult.kind === "STALE";
      const recordsAreBound = evidenceCanBindReviews && parsed.records.every((record) => {
        const youtube = evidenceById.get(record.identity.videoId)?.youtube;
        const releaseEvidence = releaseEvidenceById.get(record.identity.videoId);
        const releaseMatch = releaseEvidence?.status === "MATCHED"
          ? releaseEvidence.matches.find(
              (match) => match.recordingId === releaseEvidence.selectedRecordingId,
            )
          : undefined;
        return inventoryIds.has(record.identity.videoId)
          && releaseEvidenceResult.kind === "CURRENT"
          && youtube !== null
          && youtube !== undefined
          && reviewMatchesCandidateIdentity(record, {
            videoId: youtube.videoId,
            videoTitle: youtube.videoTitle,
            channelId: youtube.channelId,
          })
          && (record.decision !== "APPROVED" || Boolean(
            releaseMatch
            && approvedReviewMatchesSelectedEvidence({
              review: record,
              inventoryEntry: inventoryResult.value?.entries.find(
                (entry) => entry.youtubeVideoId === record.identity.videoId,
              ),
              suggestion: suggestionsById.get(record.identity.videoId),
              releaseEvidence,
            })
          ));
      });
      const approved = parsed.records.filter((record) => record.decision === "APPROVED").length;
      const currentApproved = recordsAreBound ? parsed.records.filter((record) => {
        if (record.decision !== "APPROVED") return false;
        const youtube = evidenceById.get(record.identity.videoId)?.youtube;
        return youtube !== null
          && youtube !== undefined
          && evidenceIsFresh(youtube.fetchedAt, input.now)
          && reviewMatchesCandidateIdentity(record, {
            videoId: youtube.videoId,
            videoTitle: youtube.videoTitle,
            channelId: youtube.channelId,
          });
      }).length : 0;
      const currentResolved = recordsAreBound ? parsed.records.length : 0;
      const unresolved = Math.max(0, inventoryIds.size - currentResolved);
      Object.assign(reviewedResult, {
        kind: recordsAreBound ? "CURRENT" as const : "UNBOUND" as const,
        value: parsed,
        approved,
        currentApproved,
        currentResolved,
        unresolved,
        details: [
          `${approved} approved and ${parsed.records.length - approved} rejected review record(s) are present.`,
          recordsAreBound
            ? "Every recorded review is bound to the selected YouTube, Apple, and MusicBrainz evidence."
            : "At least one review identity or selected metadata match is not bound to the current evidence chain.",
          ...(unresolved > 0
            ? [`${unresolved}/${inventoryIds.size} inventoried track(s) remain unresolved and are excluded.`]
            : ["Every inventoried track has an explicit current approval or rejection."]),
        ],
      });
    } catch (error) {
      Object.assign(reviewedResult, {
        kind: "INVALID" as const,
        details: [
          `reviewed.v1.json is invalid: ${error instanceof Error ? error.message : "unknown error"}`,
        ],
      });
    }
  }

  const checkpointRoot = path.join(
    input.mediaRoot ?? path.resolve(input.cwd, "invalid-media-root"),
    "private",
    "checkpoints",
  );
  const checkpointFiles = input.mediaRoot ? await jsonFilesRecursively(checkpointRoot) : [];
  const checkpointResult: BulkReadiness["checkpoints"] = {
    root: checkpointRoot,
    kind: checkpointFiles.length === 0 ? "MISSING" : "INVALID",
    current: [],
    fileCount: checkpointFiles.length,
    invalidCount: 0,
    details: checkpointFiles.length === 0
      ? ["No per-track bulk separation checkpoints exist yet."]
      : [],
  };
  const inventory = inventoryResult.value;
  const settings = currentSeparationSettings(input.environment);
  const canonicalMediaRoot = input.mediaRoot
    ? await realpath(input.mediaRoot).catch(() => null)
    : null;
  if (
    checkpointFiles.length > 0
    && inventory
    && settings
    && input.mediaRoot
    && canonicalMediaRoot
  ) {
    const inventoryById = new Map(
      inventory.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
    );
    const currentByVideoId = new Map<string, PrivateLibrarySeparationCheckpoint>();
    let invalidCount = 0;
    for (const checkpointFile of checkpointFiles) {
      let parsed;
      try {
        parsed = privateLibrarySeparationCheckpointSchema.parse(await readJson(checkpointFile));
      } catch {
        invalidCount += 1;
        continue;
      }
      const inventoried = inventoryById.get(parsed.youtubeVideoId);
      const expectedFingerprint = inventoried
        ? privateLibrarySeparationInputFingerprint({
            youtubeVideoId: parsed.youtubeVideoId,
            sourceSha256: inventoried.source.sha256,
            excerptStartSeconds: inventoried.source.excerptStartSeconds,
            settings,
          })
        : null;
      const assetsCurrent = (
        await Promise.all(parsed.arrangement.stems.map((stem) => currentCheckpointAsset({
          mediaRoot: input.mediaRoot as string,
          canonicalMediaRoot,
          stem,
        })))
      ).every(Boolean);
      if (
        !inventoried
        || !inventorySourcesMatch(inventoried.source, parsed.source)
        || parsed.inputFingerprint !== expectedFingerprint
        || !assetsCurrent
      ) {
        invalidCount += 1;
        continue;
      }
      const previous = currentByVideoId.get(parsed.youtubeVideoId);
      if (!previous || parsed.completedAt > previous.completedAt) {
        currentByVideoId.set(parsed.youtubeVideoId, parsed);
      }
    }
    const current = [...currentByVideoId.values()];
    const kind = current.length === inventory.entries.length
      ? "CURRENT" as const
      : current.length > 0 ? "PARTIAL" as const : "INVALID" as const;
    Object.assign(checkpointResult, {
      kind,
      current,
      invalidCount,
      details: [
        `${current.length}/${inventory.entries.length} inventoried track(s) have a current, source-bound v2 checkpoint with every WAV byte, checksum, and header verified.`,
        ...(invalidCount > 0
          ? [`${invalidCount} stale or invalid checkpoint file(s) are ignored.`]
          : []),
      ],
    });
  } else if (checkpointFiles.length > 0) {
    checkpointResult.invalidCount = checkpointFiles.length;
    checkpointResult.details = [
      settings
        ? "Checkpoints cannot be bound until a valid bulk inventory and MEDIA_ROOT are available."
        : "Current separation environment settings are invalid, so checkpoints cannot be verified.",
    ];
  }

  let seedableCount = 0;
  let seedableRevisionBindings: BulkReadiness["seedableRevisionBindings"] = [];
  if (
    inventoryResult.value
    && inventoryResult.sourceFilesReady === inventoryResult.value.entries.length
    && inventoryResult.missingSources.length === 0
    && evidenceResult.value
    && evidenceResult.kind === "CURRENT"
    && releaseEvidenceResult.value
    && releaseEvidenceResult.kind === "CURRENT"
    && releaseEvidenceResult.matched > 0
    && reviewedResult.value
    && reviewedResult.kind === "CURRENT"
  ) {
    const seedPlan = planBulkPrivateLibrarySeed({
      inventory: inventoryResult.value,
      youtubeEvidence: evidenceResult.value,
      reviewed: reviewedResult.value,
      validCheckpoints: checkpointResult.current,
      now: input.now,
      ignoreViewThresholds: privateLibraryIgnoreViewThresholdsEnabled(input.environment),
    });
    seedableCount = seedPlan.tracks.length;
    seedableRevisionBindings = seedPlan.tracks.map((track) => ({
      youtubeVideoId: track.youtubeVideoId,
      sourceFingerprint: bulkPrivateLibraryRevisionFingerprint(track),
      checkpoint: track.checkpoint,
    }));
  }

  return {
    inventory: inventoryResult,
    youtubeEvidence: evidenceResult,
    releaseEvidence: releaseEvidenceResult,
    reviewed: reviewedResult,
    checkpoints: checkpointResult,
    identitySuggestionsReady: identitySuggestionsBound,
    seedableCount,
    seedableRevisionBindings,
  };
}

function displayPath(cwd: string, filePath: string): string {
  const relative = path.relative(cwd, filePath);
  return relative && !relative.startsWith(`..${path.sep}`) && relative !== ".."
    ? relative.replaceAll("\\", "/")
    : filePath.replaceAll("\\", "/");
}

function safeMediaRoot(cwd: string, environment: NodeJS.ProcessEnv): string | null {
  const configured = (environment.MEDIA_ROOT ?? "var/media")
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "");
  if (
    !configured
    || path.isAbsolute(configured)
    || configured.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    return null;
  }
  return path.resolve(cwd, configured);
}

function safeMappedSourcePath(sourceRoot: string, relativePath: string): string | null {
  if (path.isAbsolute(relativePath)) return null;
  const resolvedRoot = path.resolve(sourceRoot);
  const resolved = path.resolve(resolvedRoot, relativePath);
  return resolved.startsWith(`${resolvedRoot}${path.sep}`) ? resolved : null;
}

async function inspectSources(sourceRoot: string): Promise<{
  ready: number;
  missing: string[];
  ambiguous: string[];
  errors: string[];
}> {
  const sourceMapPath = path.join(sourceRoot, "sources.json");
  let configuredSongs: Record<string, { file: string }> = {};
  const errors: string[] = [];
  if (await existingFile(sourceMapPath)) {
    try {
      const raw = await readJson(sourceMapPath);
      if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.songs)) {
        throw new Error("sources.json must contain version 1 and a songs object");
      }
      const knownSlugs = new Set(PRIVATE_LIBRARY_SONGS.map((song) => song.slug));
      for (const [slug, entry] of Object.entries(raw.songs)) {
        if (!knownSlugs.has(slug as (typeof PRIVATE_LIBRARY_SONGS)[number]["slug"])) {
          throw new Error(`sources.json contains unknown song slug ${slug}`);
        }
        if (!isRecord(entry) || typeof entry.file !== "string" || !entry.file.trim()) {
          throw new Error(`sources.json entry ${slug} must name a relative file`);
        }
        configuredSongs[slug] = { file: entry.file };
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "sources.json is invalid");
      configuredSongs = {};
    }
  }

  const missing: string[] = [];
  const ambiguous: string[] = [];
  let ready = 0;
  for (const song of PRIVATE_LIBRARY_SONGS) {
    const configured = configuredSongs[song.slug];
    if (configured) {
      const resolved = safeMappedSourcePath(sourceRoot, configured.file);
      if (!resolved) {
        errors.push(`sources.json path for ${song.slug} escapes the source root`);
        missing.push(song.slug);
      } else if (await existingFile(resolved)) {
        ready += 1;
      } else {
        missing.push(song.slug);
      }
      continue;
    }
    const matches = (
      await Promise.all(PRIVATE_AUDIO_SOURCE_EXTENSIONS.map(async (extension) => {
        const candidate = path.join(sourceRoot, `${song.slug}${extension}`);
        return (await existingFile(candidate)) ? candidate : null;
      }))
    ).filter((candidate): candidate is string => candidate !== null);
    if (matches.length === 1) ready += 1;
    else if (matches.length > 1) ambiguous.push(song.slug);
    else missing.push(song.slug);
  }
  return { ready, missing, ambiguous, errors };
}

async function inspectManifest(mediaRoot: string | null): Promise<{
  kind: ContentReadinessReport["facts"]["manifestKind"];
  path: string;
  details: string[];
}> {
  const manifestPath = path.join(mediaRoot ?? "invalid-media-root", "private", "manifest.json");
  if (!mediaRoot) {
    return {
      kind: "INVALID",
      path: manifestPath,
      details: ["MEDIA_ROOT is not a safe project-relative path."],
    };
  }
  if (!(await existingFile(manifestPath))) {
    return {
      kind: "MISSING",
      path: manifestPath,
      details: [
        "No legacy fixed-five aggregate manifest exists; the bulk-v2 pipeline uses per-track checkpoints instead.",
      ],
    };
  }
  let raw: unknown;
  try {
    raw = await readJson(manifestPath);
  } catch {
    return {
      kind: "INVALID",
      path: manifestPath,
      details: ["The private audio manifest is not valid JSON."],
    };
  }
  if (
    isRecord(raw)
    && raw.generator === "musicue-private-midi-synth"
    && raw.generatorVersion === 1
  ) {
    return {
      kind: "LEGACY_MIDI_V1",
      path: manifestPath,
      details: [
        "The legacy fixed-five manifest identifies the retired v1 MIDI synthesizer.",
        `Current audio must use ${PRIVATE_AUDIO_GENERATOR} v${PRIVATE_AUDIO_GENERATOR_VERSION} with operator-supplied recordings.`,
      ],
    };
  }
  if (
    !isRecord(raw)
    || raw.generator !== PRIVATE_AUDIO_GENERATOR
    || raw.generatorVersion !== PRIVATE_AUDIO_GENERATOR_VERSION
    || !isRecord(raw.provenance)
    || raw.provenance.sourceAudioUsed !== true
    || raw.provenance.separatedSourceAudio !== true
    || !isRecord(raw.format)
    || raw.format.sampleRate !== 44_100
    || raw.format.channels !== 2
    || raw.format.bitsPerSample !== 24
    || raw.format.frameCount !== 44_100 * 24
    || !Array.isArray(raw.arrangements)
  ) {
    return {
      kind: "INVALID",
      path: manifestPath,
      details: ["The manifest does not satisfy the current v2 source-separation identity and format."],
    };
  }

  const arrangements = new Map<string, JsonRecord>();
  for (const value of raw.arrangements) {
    if (!isRecord(value) || typeof value.slug !== "string" || arrangements.has(value.slug)) {
      return {
        kind: "INVALID",
        path: manifestPath,
        details: ["The v2 manifest contains an invalid or duplicate arrangement slug."],
      };
    }
    arrangements.set(value.slug, value);
  }
  const missingAssets: string[] = [];
  for (const song of PRIVATE_LIBRARY_SONGS) {
    const arrangement = arrangements.get(song.slug);
    if (!arrangement || !Array.isArray(arrangement.stems)
      || arrangement.stems.length !== song.stems.length) {
      return {
        kind: "INVALID",
        path: manifestPath,
        details: [`The v2 manifest is missing the required four-stem arrangement for ${song.slug}.`],
      };
    }
    for (const stem of arrangement.stems) {
      if (!isRecord(stem) || typeof stem.storageKey !== "string"
        || !stem.storageKey.startsWith(`private/v${PRIVATE_AUDIO_GENERATOR_VERSION}/${song.slug}/`)) {
        return {
          kind: "INVALID",
          path: manifestPath,
          details: [`The v2 manifest has an invalid storage key for ${song.slug}.`],
        };
      }
      const assetPath = path.resolve(mediaRoot, ...stem.storageKey.split("/"));
      if (!assetPath.startsWith(`${mediaRoot}${path.sep}`) || !(await existingFile(assetPath))) {
        missingAssets.push(stem.storageKey);
      }
    }
  }
  if (arrangements.size !== PRIVATE_LIBRARY_SONGS.length || missingAssets.length > 0) {
    return {
      kind: "INVALID",
      path: manifestPath,
      details: [
        arrangements.size !== PRIVATE_LIBRARY_SONGS.length
          ? `Expected ${PRIVATE_LIBRARY_SONGS.length} v2 arrangements; found ${arrangements.size}.`
          : `${missingAssets.length} v2 stem file(s) referenced by the manifest are missing.`,
      ],
    };
  }
  return {
    kind: "LEGACY_FIXED_FIVE_V2",
    path: manifestPath,
    details: [
      "A complete source-separated fixed-five manifest is present, but that aggregate catalogue is legacy.",
      "The current arbitrary-size bulk-v2 pipeline uses inventory.v1.json and per-track checkpoints instead.",
    ],
  };
}

async function inspectCorpus(corpusPath: string, now: Date): Promise<{
  kind: ContentReadinessReport["facts"]["corpusKind"];
  count: number;
  fresh: boolean;
  details: string[];
}> {
  if (!(await existingFile(corpusPath))) {
    return { kind: "MISSING", count: 0, fresh: false, details: ["No corpus snapshot exists."] };
  }
  let raw: unknown;
  try {
    raw = await readJson(corpusPath);
  } catch {
    return {
      kind: "INVALID",
      count: 0,
      fresh: false,
      details: ["The corpus snapshot is not valid JSON."],
    };
  }
  const rawCandidates = isRecord(raw) && Array.isArray(raw.candidates) ? raw.candidates : [];
  const legacyCount = rawCandidates.filter((candidate) =>
    isRecord(candidate) && candidate.hydrationMethod === "YOUTUBE_WATCH_PAGE").length;
  if (legacyCount > 0) {
    return {
      kind: "LEGACY_WATCH_PAGE",
      count: legacyCount,
      fresh: false,
      details: [
        `${legacyCount} candidate(s) came from the retired YOUTUBE_WATCH_PAGE path.`,
        "This legacy discovery snapshot is non-importable and is ignored by the exact-ID bulk-v2 pipeline.",
      ],
    };
  }
  const parsed = discoveredYouTubeCorpusSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      kind: "INVALID",
      count: rawCandidates.length,
      fresh: false,
      details: ["The corpus snapshot does not satisfy the current Data API allowlist."],
    };
  }
  const expired = parsed.data.candidates.filter((candidate) =>
    Date.parse(candidate.fetchedAt) + YOUTUBE_CORPUS_RETENTION_MS <= now.valueOf()).length;
  return {
    kind: "LEGACY_DATA_API_CORPUS",
    count: parsed.data.candidates.length,
    fresh: parsed.data.candidates.length > 0 && expired === 0,
    details: [
      `${parsed.data.candidates.length} allowlisted Data API candidate(s) are present in the legacy discovery queue.`,
      "The bulk-v2 pipeline ignores this queue and hydrates exact inventory video IDs into var/private-library/youtube.v1.json.",
      ...(expired > 0
        ? [`${expired} candidate(s) reached the 30-day metadata refresh deadline.`]
        : []),
    ],
  };
}

function resolveSqlitePath(cwd: string, environment: NodeJS.ProcessEnv): string | null {
  if (environment.DATABASE_KIND !== "sqlite") return null;
  const url = environment.DATABASE_URL?.trim();
  if (!url?.startsWith("file:")) return null;
  const withoutQuery = url.slice("file:".length).split("?", 1)[0];
  if (!withoutQuery) return null;
  const decoded = decodeURIComponent(withoutQuery);
  const resolved = path.resolve(cwd, decoded);
  return resolved === cwd || resolved.startsWith(`${cwd}${path.sep}`) ? resolved : null;
}

function inspectSqliteInventory(
  cwd: string,
  databasePath: string,
  seedableRevisionBindings: readonly BulkReadiness["seedableRevisionBindings"][number][],
): { inventory: ContentDatabaseInventory | null; error: string | null } {
  let database: SQLiteDatabase | null = null;
  try {
    database = new NodeSqliteDatabase(databasePath, { readOnly: true });
    const tableRows = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all() as { name: string }[];
    const tables = new Set(tableRows.map((row) => row.name));
    const count = (table: string, suffix = ""): number => {
      if (!tables.has(table)) return 0;
      const row = database
        ?.prepare(`SELECT COUNT(*) AS value FROM \"${table}\" ${suffix}`)
        .get() as { value?: number | bigint } | undefined;
      return Number(row?.value ?? 0);
    };
    const queryCount = (requiredTables: readonly string[], query: string): number => {
      if (requiredTables.some((table) => !tables.has(table))) return 0;
      try {
        const row = database?.prepare(query).get() as {
          value?: number | bigint;
        } | undefined;
        return Number(row?.value ?? 0);
      } catch {
        // An older local schema can lack bulk-v2 columns. It is legacy, not an
        // excuse for a read-only readiness check to mutate or fail the DB.
        return 0;
      }
    };
    const checkpointBoundRevisionCount = (): number => {
      const required = [
        "Song",
        "Arrangement",
        "ArrangementRevision",
        "Stem",
        "MediaAsset",
        "Pack",
        "PackItem",
      ];
      if (required.some((table) => !tables.has(table))) return 0;
      try {
        const rows = database?.prepare(`
          SELECT r.id AS revisionId,
                 r.sourceFingerprint AS sourceFingerprint,
                 s.youtubeVideoId AS youtubeVideoId,
                 st.slot AS slot,
                 st.instrument AS instrument,
                 st.label AS label,
                 st.trimStartMs AS trimStartMs,
                 st.trimEndMs AS trimEndMs,
                 ma.storageKey AS storageKey,
                 ma.storageKind AS storageKind,
                 ma.contentType AS contentType,
                 ma.bytes AS bytes,
                 ma.checksumSha256 AS checksumSha256,
                 ma.sampleRate AS sampleRate,
                 ma.frameCount AS frameCount,
                 ma.durationMs AS durationMs,
                 ma.quarantined AS quarantined
            FROM "PackItem" pi
            JOIN "Pack" p ON p.id = pi.packId
            JOIN "ArrangementRevision" r ON r.id = pi.revisionId
            JOIN "Arrangement" a ON a.id = r.arrangementId
            JOIN "Song" s ON s.id = a.songId
            JOIN "Stem" st ON st.revisionId = r.id
            JOIN "MediaAsset" ma ON ma.id = st.mediaAssetId
           WHERE p.slug = 'private-library'
             AND p.published = 1
             AND a.status = 'PRIVATE'
             AND a.publicKey LIKE 'private-youtube-%'
             AND s.youtubeVideoId IS NOT NULL
             AND r.sourceFingerprint IS NOT NULL
             AND r.selectable = 1
           ORDER BY r.id, st.slot
        `).all() as Array<{
          revisionId: string;
          sourceFingerprint: string;
          youtubeVideoId: string;
          slot: number;
          instrument: string;
          label: string;
          trimStartMs: number;
          trimEndMs: number | null;
          storageKey: string;
          storageKind: string;
          contentType: string;
          bytes: number;
          checksumSha256: string;
          sampleRate: number;
          frameCount: number;
          durationMs: number;
          quarantined: number;
        }> | undefined;
        const byRevision = new Map<string, typeof rows>();
        for (const row of rows ?? []) {
          byRevision.set(row.revisionId, [...(byRevision.get(row.revisionId) ?? []), row]);
        }
        return [...byRevision.values()].filter((revisionRows) =>
          revisionRows !== undefined && seedableRevisionBindings.some((binding) =>
            revisionRows.length === binding.checkpoint.arrangement.stems.length
            && revisionRows[0]?.youtubeVideoId === binding.youtubeVideoId
            && revisionRows[0]?.sourceFingerprint === binding.sourceFingerprint
            && revisionRows.every((row, index) => {
              const stem = binding.checkpoint.arrangement.stems[index];
              return stem !== undefined
                && row.quarantined === 0
                && row.slot === stem.slot
                && row.instrument === stem.instrument
                && row.label === stem.label
                && row.trimStartMs === 0
                && row.trimEndMs === null
                && row.storageKey === stem.storageKey
                && row.storageKind === "FILESYSTEM"
                && row.contentType === "audio/wav"
                && row.bytes === stem.bytes
                && row.checksumSha256 === stem.sha256
                && row.sampleRate === stem.sampleRate
                && row.frameCount === stem.frameCount
                && row.durationMs === Math.round(stem.durationSeconds * 1_000);
            }))).length;
      } catch {
        return 0;
      }
    };
    return {
      inventory: {
        path: displayPath(cwd, databasePath),
        songs: count("Song"),
        privateArrangements: count("Arrangement", "WHERE status = 'PRIVATE'"),
        publishedArrangements: count("Arrangement", "WHERE status = 'PUBLISHED'"),
        publishedDailyPuzzles: count("DailyPuzzle", "WHERE published = 1"),
        mediaAssetsV1: count("MediaAsset", "WHERE storageKey LIKE 'private/v1/%'"),
        mediaAssetsV2: count("MediaAsset", "WHERE storageKey LIKE 'private/v2/%'"),
        corpusCandidates: count("YouTubeCorpusCandidate"),
        corpusDataApiCandidates: count(
          "YouTubeCorpusCandidate",
          "WHERE hydrationMethod = 'YOUTUBE_DATA_API_V3'",
        ),
        corpusLegacyCandidates: count(
          "YouTubeCorpusCandidate",
          "WHERE hydrationMethod = 'YOUTUBE_WATCH_PAGE'",
        ),
        corpusPendingCandidates: count(
          "YouTubeCorpusCandidate",
          "WHERE reviewStatus = 'PENDING'",
        ),
        bulkPrivateSongs: queryCount(
          ["Song", "Arrangement"],
          `SELECT COUNT(DISTINCT s.id) AS value
             FROM "Song" s
             JOIN "Arrangement" a ON a.songId = s.id
            WHERE s.youtubeVideoId IS NOT NULL
              AND a.status = 'PRIVATE'
              AND a.publicKey LIKE 'private-youtube-%'`,
        ),
        bulkPrivateArrangements: queryCount(
          ["Song", "Arrangement"],
          `SELECT COUNT(*) AS value
             FROM "Arrangement" a
             JOIN "Song" s ON s.id = a.songId
            WHERE a.status = 'PRIVATE'
              AND a.publicKey LIKE 'private-youtube-%'
              AND s.youtubeVideoId IS NOT NULL`,
        ),
        bulkPrivateSelectableRevisions: queryCount(
          ["Song", "Arrangement", "ArrangementRevision", "Stem", "MediaAsset"],
          `SELECT COUNT(DISTINCT r.id) AS value
             FROM "ArrangementRevision" r
             JOIN "Arrangement" a ON a.id = r.arrangementId
             JOIN "Song" s ON s.id = a.songId
            WHERE a.status = 'PRIVATE'
              AND a.publicKey LIKE 'private-youtube-%'
              AND s.youtubeVideoId IS NOT NULL
              AND r.sourceFingerprint IS NOT NULL
              AND r.selectable = 1
              AND (
                SELECT COUNT(*)
                  FROM "Stem" st
                  JOIN "MediaAsset" ma ON ma.id = st.mediaAssetId
                 WHERE st.revisionId = r.id
                   AND ma.storageKey LIKE 'private/v2/%'
              ) BETWEEN 2 AND 6
              AND NOT EXISTS (
                SELECT 1
                  FROM "Stem" st
                  JOIN "MediaAsset" ma ON ma.id = st.mediaAssetId
                 WHERE st.revisionId = r.id
                   AND ma.storageKey NOT LIKE 'private/v2/%'
              )`,
        ),
        bulkPrivateCheckpointBoundRevisions: checkpointBoundRevisionCount(),
        bulkPrivatePackItems: queryCount(
          ["Song", "Arrangement", "ArrangementRevision", "Pack", "PackItem"],
          `SELECT COUNT(*) AS value
             FROM "PackItem" pi
             JOIN "Pack" p ON p.id = pi.packId
             JOIN "ArrangementRevision" r ON r.id = pi.revisionId
             JOIN "Arrangement" a ON a.id = r.arrangementId
             JOIN "Song" s ON s.id = a.songId
            WHERE p.slug = 'private-library'
              AND p.published = 1
              AND a.status = 'PRIVATE'
              AND a.publicKey LIKE 'private-youtube-%'
              AND s.youtubeVideoId IS NOT NULL
              AND r.sourceFingerprint IS NOT NULL
              AND r.selectable = 1`,
        ),
      },
      error: null,
    };
  } catch (error) {
    return {
      inventory: null,
      error: error instanceof Error ? error.message : "The SQLite inventory could not be read.",
    };
  } finally {
    database?.close();
  }
}

async function commandAvailable(
  command: string,
  environment: NodeJS.ProcessEnv,
): Promise<boolean> {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (path.isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    try {
      await access(trimmed);
      return true;
    } catch {
      return false;
    }
  }
  const extensions = process.platform === "win32"
    ? (environment.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
    : [""];
  const hasExtension = path.extname(trimmed) !== "";
  for (const directory of (environment.PATH ?? "").split(delimiter).filter(Boolean)) {
    const candidates = hasExtension
      ? [path.join(directory, trimmed)]
      : extensions.map((extension) => path.join(directory, `${trimmed}${extension.toLowerCase()}`));
    for (const candidate of candidates) {
      if (await existingFile(candidate)) return true;
    }
  }
  return false;
}

const makeStage = (
  id: ContentReadinessStage["id"],
  status: ContentReadinessStatus,
  summary: string,
  details: string[],
  nextCommand: string | null,
): ContentReadinessStage => ({ id, status, summary, details, nextCommand });

/**
 * Performs a read-only, offline audit. It never calls YouTube, invokes Demucs,
 * downloads a model/recording, changes the database, or rewrites legacy files.
 */
export async function inspectContentReadiness(
  options: ReadinessOptions = {},
): Promise<ContentReadinessReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const environment = options.environment ?? process.env;
  const now = options.now ?? new Date();
  if (Number.isNaN(now.valueOf())) throw new Error("Content readiness time must be valid.");
  const youtubeApiKey = environment.YOUTUBE_API_KEY?.trim() ?? "";
  const youtubeApiKeyPresent = youtubeApiKey.length > 0;
  const youtubeApiKeyValidShape = standardGoogleApiKeyPattern.test(youtubeApiKey);
  const privateMode = privateLibraryModeEnabled(environment);
  const ignoreViewThresholds = privateLibraryIgnoreViewThresholdsEnabled(environment);
  const configuredSourceRoot = path.resolve(
    cwd,
    environment.PRIVATE_LIBRARY_SOURCE_ROOT ?? "var/source-audio/private",
  );
  const mediaRoot = safeMediaRoot(cwd, environment);
  const corpusPath = path.resolve(
    options.corpusPath ?? path.join(cwd, "var/corpus/youtube/discovered.v1.json"),
  );
  const bulkInventoryPath = path.resolve(
    options.bulkInventoryPath ?? path.join(cwd, "var/private-library/inventory.v1.json"),
  );
  const bulkYouTubeEvidencePath = path.resolve(
    options.bulkYouTubeEvidencePath ?? path.join(cwd, "var/private-library/youtube.v1.json"),
  );
  const bulkIdentitySuggestionsPath = path.resolve(
    options.bulkIdentitySuggestionsPath
      ?? path.join(cwd, "var/private-library/identity-suggestions.v1.json"),
  );
  const bulkReleaseEvidencePath = path.resolve(
    options.bulkReleaseEvidencePath
      ?? path.join(cwd, "var/private-library/release-evidence.v1.json"),
  );
  const bulkReviewedPath = path.resolve(
    options.bulkReviewedPath ?? path.join(cwd, "var/private-library/reviewed.v1.json"),
  );

  const [legacySources, manifest, corpus, bulk, automaticTools] = await Promise.all([
    inspectSources(configuredSourceRoot),
    inspectManifest(mediaRoot),
    inspectCorpus(corpusPath, now),
    inspectBulkReadiness({
      cwd,
      environment,
      now,
      mediaRoot,
      inventoryPath: bulkInventoryPath,
      youtubeEvidencePath: bulkYouTubeEvidencePath,
      identitySuggestionsPath: bulkIdentitySuggestionsPath,
      releaseEvidencePath: bulkReleaseEvidencePath,
      reviewedPath: bulkReviewedPath,
    }),
    options.toolAvailability
      ? Promise.resolve(options.toolAvailability)
      : Promise.all([
          commandAvailable(environment.FFMPEG_PATH ?? "ffmpeg", environment),
          commandAvailable(environment.FFPROBE_PATH ?? "ffprobe", environment),
          commandAvailable(
            environment.MUSICUE_DEMUCS_PYTHON
              ?? environment.MUSICUE_DEMUCS_COMMAND
              ?? environment.UV_PATH
              ?? "uv",
            environment,
          ),
        ]).then(([ffmpeg, ffprobe, separator]) => ({ ffmpeg, ffprobe, separator })),
  ]);

  const databasePath = resolveSqlitePath(cwd, environment);
  const databaseResult = databasePath && await existingFile(databasePath)
    ? inspectSqliteInventory(cwd, databasePath, bulk.seedableRevisionBindings)
    : {
        inventory: null,
        error: databasePath
          ? `SQLite database is missing at ${displayPath(cwd, databasePath)}.`
          : "A project-local SQLite DATABASE_URL is not configured.",
      };

  const audioToolsReady = automaticTools.ffmpeg
    && automaticTools.ffprobe
    && automaticTools.separator;
  const bulkInventoryCount = bulk.inventory.value?.entries.length ?? 0;
  const sourcesReady = bulk.inventory.kind === "CURRENT"
    && bulkInventoryCount > 0
    && bulk.inventory.sourceFilesReady === bulkInventoryCount
    && bulk.inventory.missingSources.length === 0;
  const audioGenerationReady = audioToolsReady && sourcesReady;
  const bulkMetadataChainCurrent = bulk.inventory.kind === "CURRENT"
    && bulk.youtubeEvidence.kind === "CURRENT"
    && bulk.youtubeEvidence.fresh > 0
    && bulk.releaseEvidence.kind === "CURRENT"
    && bulk.reviewed.kind === "CURRENT";
  const bulkMetadataUsable = bulkMetadataChainCurrent
    && bulk.releaseEvidence.matched > 0
    && bulk.reviewed.currentApproved > 0;
  const bulkMetadataComplete = bulkMetadataUsable
    && bulk.youtubeEvidence.available === bulkInventoryCount
    && bulk.youtubeEvidence.fresh === bulkInventoryCount
    && bulk.reviewed.currentResolved === bulkInventoryCount
    && bulk.reviewed.unresolved === 0;
  const legacyCorpusPresent = corpus.kind !== "MISSING";
  const legacyManifestPresent = manifest.kind !== "MISSING";
  const currentCheckpointCount = bulk.checkpoints.current.length;
  const audioCorpusComplete = audioGenerationReady
    && bulkInventoryCount > 0
    && currentCheckpointCount === bulkInventoryCount;
  const audioCorpusPartial = audioGenerationReady
    && currentCheckpointCount > 0
    && currentCheckpointCount < bulkInventoryCount;
  const databaseInventory = databaseResult.inventory;
  const databaseBoundRevisions = databaseInventory?.bulkPrivateCheckpointBoundRevisions ?? 0;
  const databaseSelectableRevisions = databaseInventory?.bulkPrivateSelectableRevisions ?? 0;
  const databasePackItems = databaseInventory?.bulkPrivatePackItems ?? 0;
  const databaseHasUnboundPlayableRows = databaseSelectableRevisions > databaseBoundRevisions
    || databasePackItems > databaseBoundRevisions;
  const databaseBulkComplete = privateMode
    && bulk.seedableCount > 0
    && databaseBoundRevisions === bulk.seedableCount
    && databaseSelectableRevisions === bulk.seedableCount
    && databasePackItems === bulk.seedableCount;
  const databaseBulkPartial = privateMode
    && bulk.seedableCount > 0
    && databaseBoundRevisions > 0
    && databaseBoundRevisions < bulk.seedableCount
    && databaseSelectableRevisions === databaseBoundRevisions
    && databasePackItems === databaseBoundRevisions;

  const evidenceReviewNextCommand = bulk.inventory.kind !== "CURRENT"
    ? "pnpm library:inventory"
    : bulk.youtubeEvidence.kind !== "CURRENT" || bulk.youtubeEvidence.fresh === 0
      ? youtubeApiKeyValidShape ? "pnpm library:hydrate" : null
      : !bulk.identitySuggestionsReady
        ? "pnpm library:suggest"
        : bulk.releaseEvidence.kind !== "CURRENT" || bulk.releaseEvidence.matched === 0
          ? "pnpm library:release-evidence"
          : bulk.reviewed.kind !== "CURRENT"
              || bulk.reviewed.currentApproved === 0
              || bulk.reviewed.currentResolved < bulkInventoryCount
            ? "pnpm library:approve-exact"
            : null;

  const stages: ContentReadinessStage[] = [
    makeStage(
      "youtube-corpus-pull",
      youtubeApiKeyValidShape && bulk.inventory.kind === "CURRENT" ? "READY" : "BLOCKED",
      youtubeApiKeyValidShape && bulk.inventory.kind === "CURRENT"
        ? "A standard-shape server-only YouTube key can hydrate the exact bulk inventory IDs."
        : youtubeApiKeyPresent && !youtubeApiKeyValidShape
          ? "YOUTUBE_API_KEY is present but is not a standard Google API key."
          : !youtubeApiKeyPresent
            ? "Bulk YouTube metadata hydration cannot run without YOUTUBE_API_KEY."
            : "Create the bulk inventory before hydrating YouTube metadata.",
      [
        `YOUTUBE_API_KEY=${youtubeApiKeyValidShape ? "standard AIza shape" : youtubeApiKeyPresent ? "invalid shape" : "missing"}.`,
        "Hydration calls videos.list for exact inventoried IDs; it never downloads audio.",
        ...(!youtubeApiKeyValidShape
          ? ["External input required: use a restricted YouTube Data API v3 key beginning with AIza, not an OAuth client ID, secret, project ID, or credential name."]
          : []),
        ...(legacyCorpusPresent
          ? [`Legacy discovery corpus (${corpus.kind}) is read-only and ignored by bulk-v2.`]
          : []),
      ],
      youtubeApiKeyValidShape && bulk.inventory.kind === "CURRENT"
        ? "pnpm library:hydrate"
        : bulk.inventory.kind !== "CURRENT" ? "pnpm library:inventory" : null,
    ),
    makeStage(
      "youtube-corpus-import",
      bulkMetadataComplete
        ? "READY"
        : bulkMetadataChainCurrent ? "PARTIAL"
        : bulk.inventory.kind === "MISSING" && legacyCorpusPresent ? "LEGACY" : "BLOCKED",
      bulkMetadataComplete
        ? "Every inventoried track has current evidence and an explicit, selected-match-bound review."
        : bulkMetadataUsable
          ? `${bulk.reviewed.currentApproved}/${bulkInventoryCount} track(s) are approved and usable; ${bulk.reviewed.unresolved} remain unresolved and excluded.`
          : bulkMetadataChainCurrent
            ? `The evidence chain is current, but ${bulk.reviewed.unresolved}/${bulkInventoryCount} track(s) still lack an explicit current review.`
        : bulk.inventory.kind === "MISSING" && legacyCorpusPresent
          ? "Only the legacy discovery corpus exists; the current bulk evidence chain is missing."
          : "The current bulk inventory/evidence/review chain is incomplete.",
      [
        ...bulk.inventory.details,
        ...bulk.youtubeEvidence.details,
        ...bulk.releaseEvidence.details,
        ...bulk.reviewed.details,
        ...(legacyCorpusPresent
          ? [`Legacy ${displayPath(cwd, corpusPath)}: ${corpus.details.join(" ")}`]
          : []),
        "Only explicit, evidence-bound approved reviews can become playable database rows.",
      ],
      evidenceReviewNextCommand,
    ),
    makeStage(
      "private-audio-generation",
      audioCorpusComplete ? "READY" : audioCorpusPartial ? "PARTIAL" : "BLOCKED",
      audioCorpusComplete
        ? `All ${bulkInventoryCount} bulk-v2 separation checkpoints are current.`
        : audioCorpusPartial
          ? `The resumable bulk-v2 separator is ready (${bulk.checkpoints.current.length}/${bulkInventoryCount} current checkpoints).`
          : audioGenerationReady
            ? `The separator is ready, but no current checkpoint exists for the ${bulkInventoryCount} inventoried track(s).`
            : "The bulk-v2 source-separation pipeline is missing an inventory, source file, or executable.",
      [
        ...bulk.inventory.details,
        ...bulk.checkpoints.details,
        `ffmpeg=${automaticTools.ffmpeg ? "found" : "missing"}, ffprobe=${automaticTools.ffprobe ? "found" : "missing"}, separator runner=${automaticTools.separator ? "found" : "missing"}.`,
        "Generation uses operator-supplied recordings and produces Drums, Bass, Accompaniment, and Vocals; it does not create MIDI.",
        ...(legacySources.ready > 0
          ? [`${legacySources.ready} fixed-five source mapping(s) are legacy and do not limit the arbitrary-size bulk inventory.`]
          : []),
      ],
      audioGenerationReady && !audioCorpusComplete
        ? "pnpm library:separate"
        : bulk.inventory.kind !== "CURRENT" ? "pnpm library:inventory" : null,
    ),
    makeStage(
      "private-library-seed",
      bulk.seedableCount > 0
        ? "READY"
        : bulk.inventory.kind === "MISSING" && legacyManifestPresent ? "LEGACY" : "BLOCKED",
      bulk.seedableCount > 0
        ? `${bulk.seedableCount} reviewed track(s) satisfy the fail-closed bulk-v2 seed intersection.`
        : bulk.inventory.kind === "MISSING" && legacyManifestPresent
          ? "Only a legacy fixed-five manifest exists; it is not accepted by the bulk-v2 seed."
          : ignoreViewThresholds
            ? "No track currently satisfies evidence, review, and checkpoint requirements together (the local view floor is waived)."
            : "No track currently satisfies evidence, review, popularity, and checkpoint requirements together.",
      [
        `${bulk.seedableCount} seedable track(s); ${bulk.releaseEvidence.matched} current original-release match(es); ${bulk.reviewed.currentApproved} current approved review(s); ${bulk.checkpoints.current.length} current checkpoint(s).`,
        ...(legacyManifestPresent
          ? [`Legacy ${displayPath(cwd, manifest.path)} (${manifest.kind}): ${manifest.details.join(" ")}`]
          : []),
        ignoreViewThresholds
          ? "The local-only view floor is waived; source bytes, WAV headers, checksums, evidence age, identity, public availability, and release evidence are still revalidated."
          : "The seed revalidates source bytes, WAV headers, checksums, evidence age, identity, and view gates before each transaction.",
      ],
      bulk.seedableCount > 0 ? "pnpm library:seed" : null,
    ),
    makeStage(
      "private-library-playback",
      databaseBulkComplete ? "READY" : databaseBulkPartial ? "PARTIAL" : "BLOCKED",
      databaseBulkComplete
        ? "The local database and runtime gate expose the seeded bulk-v2 private pack."
        : databaseHasUnboundPlayableRows
          ? "The private pack contains selectable or scheduled rows that are not bound to the current verified seed intersection."
          : databaseBulkPartial
            ? `${databaseBoundRevisions}/${bulk.seedableCount} currently eligible revisions are safely available in the local private pack.`
        : "No seeded current bulk-v2 private pack is available through the player runtime.",
      [
        `Private runtime gate=${privateMode ? "enabled" : "disabled"}.`,
        ...(databaseResult.inventory
          ? [
              `Bulk-v2 DB rows: songs=${databaseResult.inventory.bulkPrivateSongs}, arrangements=${databaseResult.inventory.bulkPrivateArrangements}, selectable revisions=${databaseResult.inventory.bulkPrivateSelectableRevisions}, checkpoint-bound playable revisions=${databaseResult.inventory.bulkPrivateCheckpointBoundRevisions}, pack items=${databaseResult.inventory.bulkPrivatePackItems}.`,
              `All private DB rows: arrangements=${databaseResult.inventory.privateArrangements}; media references v1=${databaseResult.inventory.mediaAssetsV1}, v2=${databaseResult.inventory.mediaAssetsV2}.`,
              ...(databaseResult.inventory.corpusCandidates > 0
                ? [`Its ${databaseResult.inventory.corpusCandidates} legacy corpus candidate row(s) remain a non-playable review queue.`]
                : []),
            ]
          : [databaseResult.error ?? "The local database inventory is unavailable."]),
      ],
      null,
    ),
    makeStage(
      "fixture-audio",
      "INFO",
      "Deterministic public-domain fixture audio can be generated locally for tests only.",
      [
        "These fixtures do not satisfy the requested contemporary popular-song catalogue and are disabled unless ALLOW_DEMO_CATALOGUE=true.",
      ],
      "pnpm audio:generate",
    ),
  ];

  return {
    offline: true,
    networkRequestsMade: 0,
    overall: stages.some((stage) => stage.status === "BLOCKED" || stage.status === "LEGACY")
      ? "BLOCKED"
      : stages.some((stage) => stage.status === "PARTIAL") ? "PARTIAL" : "READY",
    stages,
    inventory: databaseResult.inventory,
    inventoryError: databaseResult.error,
    facts: {
      youtubeApiKeyPresent,
      youtubeApiKeyValidShape,
      privateLibraryModeEnabled: privateMode,
      privateLibraryIgnoreViewThresholdsEnabled: ignoreViewThresholds,
      sourceRoot: displayPath(cwd, bulk.inventory.sourceRoot),
      sourceFilesReady: bulk.inventory.sourceFilesReady,
      sourceFilesRequired: bulkInventoryCount,
      missingSourceSlugs: bulk.inventory.missingSources,
      ambiguousSourceSlugs: [],
      corpusPath: displayPath(cwd, corpusPath),
      corpusCandidateCount: corpus.count,
      corpusKind: corpus.kind,
      manifestPath: displayPath(cwd, manifest.path),
      manifestKind: manifest.kind,
      bulkInventoryPath: displayPath(cwd, bulk.inventory.path),
      bulkInventoryKind: bulk.inventory.kind,
      bulkInventoryCount,
      bulkYouTubeEvidencePath: displayPath(cwd, bulk.youtubeEvidence.path),
      bulkYouTubeEvidenceKind: bulk.youtubeEvidence.kind,
      bulkYouTubeEvidenceCount: bulk.youtubeEvidence.available,
      bulkReleaseEvidencePath: displayPath(cwd, bulk.releaseEvidence.path),
      bulkReleaseEvidenceKind: bulk.releaseEvidence.kind,
      bulkReleaseEvidenceBound: bulk.releaseEvidence.kind === "CURRENT",
      bulkReleaseEvidenceMatchedCount: bulk.releaseEvidence.matched,
      bulkReviewedPath: displayPath(cwd, bulk.reviewed.path),
      bulkReviewedKind: bulk.reviewed.kind,
      bulkReviewedApprovedCount: bulk.reviewed.currentApproved,
      bulkReviewedResolvedCount: bulk.reviewed.currentResolved,
      bulkReviewedUnresolvedCount: bulk.reviewed.unresolved,
      bulkCheckpointRoot: displayPath(cwd, bulk.checkpoints.root),
      bulkCheckpointKind: bulk.checkpoints.kind,
      bulkCheckpointCount: bulk.checkpoints.current.length,
      bulkSeedableCount: bulk.seedableCount,
      ffmpegAvailable: automaticTools.ffmpeg,
      ffprobeAvailable: automaticTools.ffprobe,
      separatorRunnerAvailable: automaticTools.separator,
    },
  };
}

export function formatContentReadiness(report: ContentReadinessReport): string {
  const lines = [
    "MusiCue content readiness (offline, read-only; no network requests)",
    "",
  ];
  for (const stage of report.stages) {
    lines.push(`${stage.status.padEnd(7)} ${stage.id}: ${stage.summary}`);
    for (const detail of stage.details) lines.push(`          ${detail}`);
    if (stage.nextCommand) lines.push(`          Next: ${stage.nextCommand}`);
  }
  lines.push(
    "",
    "Bulk-v2 artifacts:",
    `  Inventory: ${report.facts.bulkInventoryKind} (${report.facts.bulkInventoryCount} recording(s)) at ${report.facts.bulkInventoryPath}`,
    `  YouTube evidence: ${report.facts.bulkYouTubeEvidenceKind} (${report.facts.bulkYouTubeEvidenceCount} record(s)) at ${report.facts.bulkYouTubeEvidencePath}`,
    `  Original-release evidence: ${report.facts.bulkReleaseEvidenceKind} (${report.facts.bulkReleaseEvidenceMatchedCount} exact match(es); input binding=${report.facts.bulkReleaseEvidenceBound ? "current" : "not current"}) at ${report.facts.bulkReleaseEvidencePath}`,
    `  Exact reviews: ${report.facts.bulkReviewedKind} (${report.facts.bulkReviewedApprovedCount} approved; ${report.facts.bulkReviewedResolvedCount} resolved; ${report.facts.bulkReviewedUnresolvedCount} unresolved) at ${report.facts.bulkReviewedPath}`,
    `  Separation checkpoints: ${report.facts.bulkCheckpointKind} (${report.facts.bulkCheckpointCount}/${report.facts.bulkInventoryCount}) at ${report.facts.bulkCheckpointRoot}`,
    `  Seedable now: ${report.facts.bulkSeedableCount}; YouTube key: ${report.facts.youtubeApiKeyValidShape ? "standard AIza shape" : report.facts.youtubeApiKeyPresent ? "invalid shape" : "missing"}`,
    "",
    "Database inventory:",
  );
  if (report.inventory) {
    lines.push(
      `  SQLite: ${report.inventory.path}`,
      `  Songs: ${report.inventory.songs}; private arrangements: ${report.inventory.privateArrangements}; published arrangements: ${report.inventory.publishedArrangements}`,
      `  Media references: v1=${report.inventory.mediaAssetsV1}, v2=${report.inventory.mediaAssetsV2}`,
      `  Bulk-v2: songs=${report.inventory.bulkPrivateSongs}, arrangements=${report.inventory.bulkPrivateArrangements}, selectable revisions=${report.inventory.bulkPrivateSelectableRevisions}, checkpoint-bound playable revisions=${report.inventory.bulkPrivateCheckpointBoundRevisions}, pack items=${report.inventory.bulkPrivatePackItems}`,
      `  Legacy corpus candidates: total=${report.inventory.corpusCandidates}, Data API=${report.inventory.corpusDataApiCandidates}, watch-page=${report.inventory.corpusLegacyCandidates}, pending=${report.inventory.corpusPendingCandidates}`,
    );
  } else {
    lines.push(`  Unavailable: ${report.inventoryError ?? "unknown reason"}`);
  }
  lines.push("", `Result: ${report.overall}`);
  return `${lines.join("\n")}\n`;
}
