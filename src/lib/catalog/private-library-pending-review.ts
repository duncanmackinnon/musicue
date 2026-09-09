import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import {
  buildExactPrivateLibraryReviews,
  type PrivateLibraryAutoReviewResult,
} from "./private-library-auto-review";
import {
  privateLibraryIdentitySuggestionsSchema,
  type IdentitySuggestionCandidate,
} from "./private-library-identity-suggestions";
import { privateLibraryInventorySchema } from "./private-library-inventory";
import {
  privateLibraryMusicBrainzEvidenceSchema,
  type MusicBrainzReleaseMatch,
} from "./private-library-musicbrainz-evidence";
import { normalizeCatalogueText } from "./normalize";
import { selectedManualCatalogueEvidenceFingerprint } from "./private-library-review-evidence";
import {
  reviewedYouTubeCorpusFileSchema,
  youtubeApprovalFingerprint,
  type ReviewedYouTubeCorpusFile,
  type ReviewedYouTubeCorpusRecord,
} from "./youtube-corpus";
import {
  privateLibraryYouTubeEvidenceSchema,
  type PrivateLibraryYouTubeMetadata,
} from "../server/private-library-youtube-evidence";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const FAILURE_REASON_LIMIT = 2_000;

export const pendingReviewDefaults = {
  inventoryPath: "var/private-library/inventory.v1.json",
  youtubePath: "var/private-library/youtube.v1.json",
  suggestionsPath: "var/private-library/identity-suggestions.v1.json",
  releaseEvidencePath: "var/private-library/release-evidence.v1.json",
  reviewedPath: "var/private-library/reviewed.v1.json",
  outputRoot: "var/private-library/reviews/pending",
} as const;

export type PendingReviewMode = "REPORT" | "APPROVE" | "REJECT";

export type PendingReviewArguments = {
  help: boolean;
  mode: PendingReviewMode;
  inventoryPath: string;
  youtubePath: string;
  suggestionsPath: string;
  releaseEvidencePath: string;
  reviewedPath: string;
  outputRoot: string;
  videoId?: string;
  itemFingerprint?: string;
  optionFingerprint?: string;
  recordingId?: string;
  confirmTitle?: string;
  confirmArtist?: string;
  confirmReleaseYear?: string;
  reviewedBy?: string;
  reason?: string;
  confirmAssociation: boolean;
};

const valueFlags = new Map<string, keyof Pick<
  PendingReviewArguments,
  | "inventoryPath"
  | "youtubePath"
  | "suggestionsPath"
  | "releaseEvidencePath"
  | "reviewedPath"
  | "outputRoot"
  | "videoId"
  | "itemFingerprint"
  | "optionFingerprint"
  | "recordingId"
  | "confirmTitle"
  | "confirmArtist"
  | "confirmReleaseYear"
  | "reviewedBy"
  | "reason"
>>([
  ["--inventory", "inventoryPath"],
  ["--youtube", "youtubePath"],
  ["--suggestions", "suggestionsPath"],
  ["--release-evidence", "releaseEvidencePath"],
  ["--reviewed", "reviewedPath"],
  ["--output-root", "outputRoot"],
  ["--video-id", "videoId"],
  ["--item-fingerprint", "itemFingerprint"],
  ["--option-fingerprint", "optionFingerprint"],
  ["--recording-id", "recordingId"],
  ["--confirm-title", "confirmTitle"],
  ["--confirm-artist", "confirmArtist"],
  ["--confirm-release-year", "confirmReleaseYear"],
  ["--reviewed-by", "reviewedBy"],
  ["--reason", "reason"],
]);

export function parsePendingReviewArguments(values: readonly string[]): PendingReviewArguments {
  const parsed: PendingReviewArguments = {
    help: false,
    mode: "REPORT",
    ...pendingReviewDefaults,
    confirmAssociation: false,
  };
  const seen = new Set<string>();
  let modeSeen = false;
  for (let index = 0; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "report" || argument === "approve" || argument === "reject") {
      if (modeSeen) throw new Error("Pass exactly one report, approve, or reject mode.");
      parsed.mode = argument.toUpperCase() as PendingReviewMode;
      modeSeen = true;
      continue;
    }
    if (argument === "--confirm-association") {
      if (seen.has(argument)) throw new Error("Pass --confirm-association at most once.");
      seen.add(argument);
      parsed.confirmAssociation = true;
      continue;
    }
    const field = valueFlags.get(argument ?? "");
    if (!field) throw new Error(`Unknown pending-review option: ${argument}`);
    if (seen.has(argument!)) throw new Error(`Pass ${argument} at most once.`);
    seen.add(argument!);
    const value = values[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
    parsed[field] = value;
    index += 1;
  }
  if (parsed.help) return parsed;
  const actionFieldsPresent = Boolean(
    parsed.videoId
    || parsed.itemFingerprint
    || parsed.optionFingerprint
    || parsed.recordingId
    || parsed.confirmTitle
    || parsed.confirmArtist
    || parsed.confirmReleaseYear
    || parsed.reviewedBy
    || parsed.reason
    || parsed.confirmAssociation,
  );
  if (parsed.mode === "REPORT" && actionFieldsPresent) {
    throw new Error("Decision options require explicit approve or reject mode.");
  }
  if (parsed.mode === "APPROVE") {
    if (
      !parsed.videoId
      || !parsed.itemFingerprint
      || !parsed.optionFingerprint
      || !parsed.recordingId
      || !parsed.confirmTitle
      || !parsed.confirmArtist
      || !parsed.confirmReleaseYear
      || !parsed.reviewedBy
      || !parsed.confirmAssociation
    ) {
      throw new Error(
        "approve requires --video-id, --item-fingerprint, --option-fingerprint, --recording-id, exact --confirm-title, --confirm-artist, --confirm-release-year, --reviewed-by, and --confirm-association.",
      );
    }
    if (parsed.reason) throw new Error("--reason is only valid for reject mode.");
  }
  if (parsed.mode === "REJECT") {
    if (!parsed.videoId || !parsed.itemFingerprint || !parsed.reviewedBy || !parsed.reason) {
      throw new Error(
        "reject requires --video-id, --item-fingerprint, --reviewed-by, and --reason.",
      );
    }
    if (
      parsed.optionFingerprint
      || parsed.recordingId
      || parsed.confirmTitle
      || parsed.confirmArtist
      || parsed.confirmReleaseYear
      || parsed.confirmAssociation
    ) {
      throw new Error("Approval-only options are not valid for reject mode.");
    }
  }
  if (parsed.videoId) youtubeVideoIdSchema.parse(parsed.videoId);
  if (parsed.itemFingerprint) sha256Schema.parse(parsed.itemFingerprint);
  if (parsed.optionFingerprint) sha256Schema.parse(parsed.optionFingerprint);
  if (parsed.recordingId && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u.test(parsed.recordingId)) {
    throw new Error("--recording-id must be a MusicBrainz UUID.");
  }
  if (parsed.confirmTitle && (parsed.confirmTitle.trim().length < 1 || parsed.confirmTitle.length > 500)) {
    throw new Error("--confirm-title must contain 1-500 characters.");
  }
  if (parsed.confirmArtist && (parsed.confirmArtist.trim().length < 1 || parsed.confirmArtist.length > 500)) {
    throw new Error("--confirm-artist must contain 1-500 characters.");
  }
  if (
    parsed.confirmReleaseYear
    && !/^(?:1\d{3}|2\d{3})$/u.test(parsed.confirmReleaseYear)
  ) {
    throw new Error("--confirm-release-year must be a four-digit year.");
  }
  if (parsed.reviewedBy && (parsed.reviewedBy.trim().length < 1 || parsed.reviewedBy.length > 200)) {
    throw new Error("--reviewed-by must contain 1-200 characters.");
  }
  if (parsed.reason && (parsed.reason.trim().length < 1 || parsed.reason.length > FAILURE_REASON_LIMIT)) {
    throw new Error(`--reason must contain 1-${FAILURE_REASON_LIMIT} characters.`);
  }
  return parsed;
}

type EvidenceBytes = {
  path: string;
  bytes: Buffer;
  sha256: string;
};

function sha256(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function hashJson(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\0`, "utf8")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function isContained(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function safeConfiguredPath(projectRoot: string, configuredPath: string): string {
  if (path.isAbsolute(configuredPath)) {
    throw new Error(`Pending-review paths must be relative to the project: ${configuredPath}`);
  }
  const resolved = path.resolve(projectRoot, configuredPath);
  if (!isContained(projectRoot, resolved)) {
    throw new Error(`Pending-review path escapes the project: ${configuredPath}`);
  }
  return resolved;
}

async function assertNoSymlinkComponents(projectRoot: string, target: string): Promise<void> {
  const relative = path.relative(projectRoot, target);
  let current = projectRoot;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const facts = await lstat(current).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (!facts) return;
    if (facts.isSymbolicLink()) {
      throw new Error(`Pending-review path contains a symbolic link: ${path.relative(projectRoot, current)}`);
    }
  }
}

async function readEvidenceFile(projectRoot: string, configuredPath: string): Promise<EvidenceBytes> {
  const filePath = safeConfiguredPath(projectRoot, configuredPath);
  await assertNoSymlinkComponents(projectRoot, filePath);
  const facts = await lstat(filePath);
  if (facts.isSymbolicLink() || !facts.isFile()) {
    throw new Error(`Pending-review evidence must be a real file: ${configuredPath}`);
  }
  const [realRoot, realFile] = await Promise.all([realpath(projectRoot), realpath(filePath)]);
  if (!isContained(realRoot, realFile)) {
    throw new Error(`Pending-review evidence escapes the real project root: ${configuredPath}`);
  }
  const bytes = await readFile(filePath);
  return { path: filePath, bytes, sha256: sha256(bytes) };
}

async function readRealContainedFile(input: {
  projectRoot: string;
  containmentRoot: string;
  filePath: string;
  label: string;
}): Promise<Buffer> {
  await assertNoSymlinkComponents(input.projectRoot, input.filePath);
  const facts = await lstat(input.filePath);
  if (facts.isSymbolicLink() || !facts.isFile()) {
    throw new Error(`${input.label} must be a real local file.`);
  }
  const [realContainmentRoot, realFile] = await Promise.all([
    realpath(input.containmentRoot),
    realpath(input.filePath),
  ]);
  if (!isContained(realContainmentRoot, realFile)) {
    throw new Error(`${input.label} escaped its expected directory.`);
  }
  return readFile(input.filePath);
}

async function readOptionalReviewed(
  projectRoot: string,
  configuredPath: string,
): Promise<{ evidence: EvidenceBytes | null; reviewed: ReviewedYouTubeCorpusFile }> {
  try {
    const evidence = await readEvidenceFile(projectRoot, configuredPath);
    return {
      evidence,
      reviewed: reviewedYouTubeCorpusFileSchema.parse(
        JSON.parse(evidence.bytes.toString("utf8")) as unknown,
      ),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      evidence: null,
      reviewed: reviewedYouTubeCorpusFileSchema.parse({ schemaVersion: 1, records: [] }),
    };
  }
}

type LoadedPendingEvidence = Awaited<ReturnType<typeof loadPendingEvidence>>;

async function loadPendingEvidence(input: {
  projectRoot: string;
  arguments: PendingReviewArguments;
  ignoreReviewedVideoId?: string;
}) {
  const inventoryFile = await readEvidenceFile(input.projectRoot, input.arguments.inventoryPath);
  const youtubeFile = await readEvidenceFile(input.projectRoot, input.arguments.youtubePath);
  const suggestionsFile = await readEvidenceFile(input.projectRoot, input.arguments.suggestionsPath);
  const releaseFile = await readEvidenceFile(input.projectRoot, input.arguments.releaseEvidencePath);
  const reviewedFile = await readOptionalReviewed(input.projectRoot, input.arguments.reviewedPath);
  const inventory = privateLibraryInventorySchema.parse(
    JSON.parse(inventoryFile.bytes.toString("utf8")) as unknown,
  );
  const youtube = privateLibraryYouTubeEvidenceSchema.parse(
    JSON.parse(youtubeFile.bytes.toString("utf8")) as unknown,
  );
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(
    JSON.parse(suggestionsFile.bytes.toString("utf8")) as unknown,
  );
  const releaseEvidence = privateLibraryMusicBrainzEvidenceSchema.parse(
    JSON.parse(releaseFile.bytes.toString("utf8")) as unknown,
  );
  if (
    youtube.inventorySha256 !== inventoryFile.sha256
    || suggestions.inventorySha256 !== inventoryFile.sha256
    || suggestions.youtubeEvidenceSha256 !== youtubeFile.sha256
    || releaseEvidence.inventorySha256 !== inventoryFile.sha256
    || releaseEvidence.youtubeEvidenceSha256 !== youtubeFile.sha256
    || releaseEvidence.identitySuggestionsSha256 !== suggestionsFile.sha256
  ) {
    throw new Error("Pending-review evidence fingerprints do not describe the same current inventory.");
  }
  const expectedIds = inventory.entries.map((entry) => entry.youtubeVideoId);
  const assertCoverage = (label: string, ids: readonly string[]) => {
    if (
      ids.length !== expectedIds.length
      || new Set(ids).size !== ids.length
      || [...ids].sort().some((id, index) => id !== [...expectedIds].sort()[index])
    ) {
      throw new Error(`${label} must cover each current inventory ID exactly once.`);
    }
  };
  assertCoverage("YouTube evidence", youtube.entries.map((entry) => entry.youtubeVideoId));
  assertCoverage("Apple suggestions", suggestions.entries.map((entry) => entry.youtubeVideoId));
  assertCoverage("MusicBrainz evidence", releaseEvidence.entries.map((entry) => entry.youtubeVideoId));
  const inventoryById = new Map(inventory.entries.map((entry) => [entry.youtubeVideoId, entry]));
  for (const entry of youtube.entries) {
    if (JSON.stringify(entry.source) !== JSON.stringify(inventoryById.get(entry.youtubeVideoId)?.source)) {
      throw new Error(`YouTube source facts changed for ${entry.youtubeVideoId}.`);
    }
  }
  const evidenceNow = new Date([
    youtube.generatedAt,
    releaseEvidence.generatedAt,
  ].sort().at(-1)!);
  const reviewedForEvaluation = input.ignoreReviewedVideoId
    ? reviewedYouTubeCorpusFileSchema.parse({
        schemaVersion: 1,
        records: reviewedFile.reviewed.records.filter(
          (record) => record.identity.videoId !== input.ignoreReviewedVideoId,
        ),
      })
    : reviewedFile.reviewed;
  const exactReview = buildExactPrivateLibraryReviews({
    suggestions,
    identitySuggestionsSha256: suggestionsFile.sha256,
    youtubeEvidence: youtube,
    youtubeEvidenceSha256: youtubeFile.sha256,
    musicBrainzEvidence: releaseEvidence,
    existing: reviewedForEvaluation,
    now: evidenceNow,
  });
  return {
    files: {
      inventory: inventoryFile,
      youtube: youtubeFile,
      suggestions: suggestionsFile,
      releaseEvidence: releaseFile,
      reviewed: reviewedFile.evidence,
    },
    inventory,
    youtube,
    suggestions,
    releaseEvidence,
    reviewed: reviewedFile.reviewed,
    exactReview,
  };
}

type UnresolvedReason = PrivateLibraryAutoReviewResult["unresolved"][number]["reason"];

const reasonDescriptions: Record<UnresolvedReason, { title: string; detail: string }> = {
  YOUTUBE_EVIDENCE_MISSING: {
    title: "YouTube evidence is missing",
    detail: "No current YouTube metadata exists for this inventoried video ID.",
  },
  YOUTUBE_NOT_PUBLIC: {
    title: "YouTube video is not publicly verifiable",
    detail: "The stored privacy or public-statistics evidence does not permit an approval.",
  },
  SUGGESTIONS_NOT_BOUND: {
    title: "Apple suggestions are not bound",
    detail: "The suggestions do not carry the current selected-video fingerprint.",
  },
  IDENTITY_CHANGED: {
    title: "Selected YouTube identity changed",
    detail: "The video title or channel no longer matches the identity used for suggestions.",
  },
  NO_EXACT_MATCH: {
    title: "No exact cross-provider identity",
    detail: "No Apple candidate exactly agrees with both the source filename and selected-video title.",
  },
  AMBIGUOUS_EXACT_MATCH: {
    title: "Multiple exact song identities",
    detail: "More than one distinct title-and-artist identity satisfies the exact checks.",
  },
  MUSICBRAINZ_EVIDENCE_MISSING: {
    title: "MusicBrainz evidence is missing",
    detail: "No current original-release evidence entry exists for this video ID.",
  },
  MUSICBRAINZ_EVIDENCE_NOT_BOUND: {
    title: "MusicBrainz evidence is stale",
    detail: "The release evidence does not match the current source or selected-video fingerprint.",
  },
  MUSICBRAINZ_IDENTITY_CHANGED: {
    title: "Apple and MusicBrainz identities disagree",
    detail: "The identity used for the MusicBrainz query differs from the current Apple candidate.",
  },
  MUSICBRAINZ_NO_EXACT_MATCH: {
    title: "No exact MusicBrainz recording",
    detail: "MusicBrainz returned no recording with the exact normalized title and artist.",
  },
  MUSICBRAINZ_RELEASE_DATE_MISSING: {
    title: "Original release date is missing",
    detail: "Exact MusicBrainz recordings exist, but none records a usable first-release date.",
  },
  MUSICBRAINZ_RELEASE_GROUP_MISSING: {
    title: "Release-group evidence is missing",
    detail: "Exact MusicBrainz recordings exist without a linked release group.",
  },
  MUSICBRAINZ_INCOMPLETE_RELEASE_EVIDENCE: {
    title: "Original-release evidence is incomplete",
    detail: "No exact MusicBrainz recording has both a first-release date and release group.",
  },
  MUSICBRAINZ_RELEASE_DATE_CONFLICT: {
    title: "Release years conflict",
    detail: "The selected MusicBrainz first-release year conflicts with the Apple catalogue year or video upload bound.",
  },
  RELEASE_YEAR_INVALID: {
    title: "Release year is invalid",
    detail: "The selected year is absent or outside the allowed evidence range.",
  },
  GENRE_MISSING: {
    title: "Genre is missing",
    detail: "The exact Apple identity has no recorded genre, so a complete catalogue row cannot be created.",
  },
  DUPLICATE_SONG_IDENTITY: {
    title: "Song identity is already represented",
    detail: "Another reviewed video already owns the same normalized title-and-artist identity.",
  },
};

export type PendingApprovalOption = {
  fingerprint: string;
  source: "MUSICBRAINZ";
  title: string;
  artist: string;
  album: string | null;
  releaseYear: number;
  releaseEvidenceUrl: string;
  genre: string;
  appleTrackId: number;
  recordingId: string;
};

export type PendingReviewItem = {
  youtubeVideoId: string;
  itemFingerprint: string;
  reason: UnresolvedReason;
  reasonTitle: string;
  reasonDetail: string;
  sourcePath: string;
  youtube: PrivateLibraryYouTubeMetadata | null;
  displayTitle: string;
  displayArtist: string;
  appleCandidates: IdentitySuggestionCandidate[];
  musicBrainzMatches: MusicBrainzReleaseMatch[];
  approvalOptions: PendingApprovalOption[];
  rejectionCommand: string | null;
  approvalCommands: Array<{ optionFingerprint: string; command: string }>;
};

export type PendingReviewModel = {
  evidenceFingerprint: string;
  sourceHashes: {
    inventory: string;
    youtube: string;
    suggestions: string;
    releaseEvidence: string;
    reviewed: string | null;
  };
  approvedAlready: number;
  rejectedAlready: number;
  exactReadyCount: number;
  items: PendingReviewItem[];
};

function powerShellQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function decisionPathFlags(arguments_: PendingReviewArguments): string {
  return [
    ["--inventory", arguments_.inventoryPath],
    ["--youtube", arguments_.youtubePath],
    ["--suggestions", arguments_.suggestionsPath],
    ["--release-evidence", arguments_.releaseEvidencePath],
    ["--reviewed", arguments_.reviewedPath],
  ].map(([flag, value]) => `${flag} ${powerShellQuote(value!)}`).join(" ");
}

function candidateIdentity(candidate: IdentitySuggestionCandidate): string {
  return `${normalizeCatalogueText(candidate.apple.trackName)}\0${normalizeCatalogueText(candidate.apple.artistName)}`;
}

function buildApprovalOptions(input: {
  itemFingerprint: string;
  youtube: PrivateLibraryYouTubeMetadata | null;
  candidates: readonly IdentitySuggestionCandidate[];
  matches: readonly MusicBrainzReleaseMatch[];
}): PendingApprovalOption[] {
  if (
    !input.youtube
    || input.youtube.publicAvailability.privacyStatus !== "public"
    || !input.youtube.publicAvailability.publicStatsViewable
  ) return [];
  const sortedCandidates = [...input.candidates].sort((left, right) =>
    right.score - left.score || left.apple.trackId - right.apple.trackId);
  const raw: Omit<PendingApprovalOption, "fingerprint">[] = [];
  for (const match of input.matches) {
    if (match.firstReleaseYear === null || match.releaseGroupIds.length === 0) continue;
    const identity = `${normalizeCatalogueText(match.title)}\0${normalizeCatalogueText(match.artistCredit)}`;
    const candidate = sortedCandidates.find((item) =>
      candidateIdentity(item) === identity && item.apple.primaryGenreName !== null);
    if (!candidate?.apple.primaryGenreName) continue;
    raw.push({
      source: "MUSICBRAINZ" as const,
      title: match.title,
      artist: match.artistCredit,
      album: candidate.apple.collectionName,
      releaseYear: match.firstReleaseYear,
      releaseEvidenceUrl: match.evidenceUrl,
      genre: candidate.apple.primaryGenreName,
      appleTrackId: candidate.apple.trackId,
      recordingId: match.recordingId,
    });
  }
  const unique = new Map<string, Omit<PendingApprovalOption, "fingerprint">>();
  for (const option of raw) {
    const key = JSON.stringify(option);
    unique.set(key, option);
  }
  return [...unique.values()]
    .sort((left, right) =>
      left.releaseYear - right.releaseYear
      || left.title.localeCompare(right.title)
      || left.artist.localeCompare(right.artist)
      || left.appleTrackId - right.appleTrackId)
    .map((option) => ({
      ...option,
      fingerprint: hashJson("musicue-pending-review-option-v1", {
        itemFingerprint: input.itemFingerprint,
        option,
      }),
    }));
}

export function buildPendingReviewModel(
  evidence: LoadedPendingEvidence,
  arguments_: PendingReviewArguments,
): PendingReviewModel {
  const sourceHashes = {
    inventory: evidence.files.inventory.sha256,
    youtube: evidence.files.youtube.sha256,
    suggestions: evidence.files.suggestions.sha256,
    releaseEvidence: evidence.files.releaseEvidence.sha256,
    reviewed: evidence.files.reviewed?.sha256 ?? null,
  };
  // Decisions are deliberately excluded: a copied command remains reversible
  // while the four underlying evidence files are unchanged. Other reviewed
  // records can still change the derived conflict reason embedded per item.
  const evidenceFingerprint = hashJson("musicue-pending-review-evidence-v1", {
    inventory: sourceHashes.inventory,
    youtube: sourceHashes.youtube,
    suggestions: sourceHashes.suggestions,
    releaseEvidence: sourceHashes.releaseEvidence,
  });
  const inventoryById = new Map(
    evidence.inventory.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const youtubeById = new Map(
    evidence.youtube.entries.map((entry) => [entry.youtubeVideoId, entry.youtube] as const),
  );
  const suggestionsById = new Map(
    evidence.suggestions.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const releaseById = new Map(
    evidence.releaseEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const),
  );
  const pathFlags = decisionPathFlags(arguments_);
  const items = evidence.exactReview.unresolved.map(({ youtubeVideoId, reason }) => {
    const inventory = inventoryById.get(youtubeVideoId)!;
    const youtube = youtubeById.get(youtubeVideoId) ?? null;
    const suggestion = suggestionsById.get(youtubeVideoId)!;
    const release = releaseById.get(youtubeVideoId)!;
    const appleCandidates = [...suggestion.candidates].sort((left, right) =>
      right.score - left.score || left.apple.trackId - right.apple.trackId);
    const musicBrainzMatches = [...release.matches].sort((left, right) =>
      left.recordingId.localeCompare(right.recordingId));
    const leadingCandidate = appleCandidates[0];
    const displayTitle = release.appleIdentity?.title
      ?? leadingCandidate?.apple.trackName
      ?? youtube?.videoTitle
      ?? inventory.source.relativePath;
    const displayArtist = release.appleIdentity?.artist
      ?? leadingCandidate?.apple.artistName
      ?? youtube?.channelTitle
      ?? "Artist unresolved";
    const itemFingerprint = hashJson("musicue-pending-review-item-v1", {
      evidenceFingerprint,
      youtubeVideoId,
      reason,
      inventory,
      youtube,
      suggestion,
      release,
    });
    const approvalOptions = buildApprovalOptions({
      itemFingerprint,
      youtube,
      candidates: appleCandidates,
      matches: musicBrainzMatches,
    });
    const base = "pnpm library:review:catalog --";
    const approvalCommands = approvalOptions.map((option) => ({
      optionFingerprint: option.fingerprint,
      command: `${base} approve ${pathFlags} --video-id ${youtubeVideoId} --item-fingerprint ${itemFingerprint} --option-fingerprint ${option.fingerprint} --recording-id ${option.recordingId} --confirm-title ${powerShellQuote(option.title)} --confirm-artist ${powerShellQuote(option.artist)} --confirm-release-year ${option.releaseYear} --reviewed-by 'Duncan' --confirm-association`,
    }));
    const reasonDescription = reasonDescriptions[reason];
    const rejectionCommand = youtube
      ? `${base} reject ${pathFlags} --video-id ${youtubeVideoId} --item-fingerprint ${itemFingerprint} --reviewed-by 'Duncan' --reason ${powerShellQuote(`Manual review rejected this association: ${reasonDescription.title}.`)}`
      : null;
    return {
      youtubeVideoId,
      itemFingerprint,
      reason,
      reasonTitle: reasonDescription.title,
      reasonDetail: reasonDescription.detail,
      sourcePath: inventory.source.relativePath,
      youtube,
      displayTitle,
      displayArtist,
      appleCandidates,
      musicBrainzMatches,
      approvalOptions,
      rejectionCommand,
      approvalCommands,
    };
  }).sort((left, right) => left.youtubeVideoId.localeCompare(right.youtubeVideoId));
  return {
    evidenceFingerprint,
    sourceHashes,
    approvedAlready: evidence.reviewed.records.filter((record) => record.decision === "APPROVED").length,
    rejectedAlready: evidence.reviewed.records.filter((record) => record.decision === "REJECTED").length,
    exactReadyCount: evidence.exactReview.approved,
    items,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function candidateRows(item: PendingReviewItem): string {
  if (item.appleCandidates.length === 0) {
    return '<p class="empty">No Apple song candidates are recorded.</p>';
  }
  return `<div class="table-scroll"><table>
    <caption>Recorded Apple catalogue candidates</caption>
    <thead><tr><th>Title</th><th>Artist</th><th>Catalog year</th><th>Track ID</th><th>Match evidence</th></tr></thead>
    <tbody>${item.appleCandidates.map((candidate) => `<tr>
      <td>${escapeHtml(candidate.apple.trackName)}</td>
      <td>${escapeHtml(candidate.apple.artistName)}</td>
      <td>${candidate.suggestedReleaseYear}</td>
      <td>${candidate.apple.trackId}</td>
      <td><a href="${escapeHtml(candidate.evidenceUrl)}">Open Apple evidence</a><br><small>${escapeHtml(candidate.confidence)} · score ${candidate.score} · ${escapeHtml(candidate.reasons.join(", "))}</small></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function recordingRows(item: PendingReviewItem): string {
  if (item.musicBrainzMatches.length === 0) {
    return '<p class="empty">No exact MusicBrainz recording matches are recorded.</p>';
  }
  return `<div class="table-scroll"><table>
    <caption>Exact MusicBrainz recording candidates</caption>
    <thead><tr><th>Title</th><th>Artist</th><th>First release</th><th>Recording ID</th><th>Evidence</th></tr></thead>
    <tbody>${item.musicBrainzMatches.map((match) => `<tr>
      <td>${escapeHtml(match.title)}</td>
      <td>${escapeHtml(match.artistCredit)}</td>
      <td>${escapeHtml(match.firstReleaseDate ?? "Missing")} ${match.firstReleaseYear === null ? "" : `(${match.firstReleaseYear})`}</td>
      <td><code>${escapeHtml(match.recordingId)}</code></td>
      <td><a href="${escapeHtml(match.evidenceUrl)}">Open MusicBrainz recording</a><br><small>score ${match.score} · ${match.releaseGroupIds.length} release group(s)</small></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function commandBlock(command: string, id: string, label: string): string {
  return `<div class="command"><p>${escapeHtml(label)}</p><code id="${id}">${escapeHtml(command)}</code><button type="button" data-copy="${id}">Copy command</button></div>`;
}

export function buildPendingReviewPage(model: PendingReviewModel): string {
  const cards = model.items.length === 0
    ? '<p class="empty card">No unresolved catalogue metadata remains in the current evidence set.</p>'
    : model.items.map((item, itemIndex) => {
      const commands = item.approvalCommands.length === 0
        ? '<p class="empty">No safe approval option is complete enough to record. Refresh or correct the evidence, or reject the association.</p>'
        : item.approvalCommands.map(({ optionFingerprint, command }, optionIndex) => {
          const option = item.approvalOptions.find((candidate) => candidate.fingerprint === optionFingerprint)!;
          return commandBlock(
            command,
            `approve-${itemIndex}-${optionIndex}`,
            `Approve ${option.title} — ${option.artist}, ${option.releaseYear}, using MusicBrainz ${option.recordingId}`,
          );
        }).join("");
      const reject = item.rejectionCommand
        ? commandBlock(item.rejectionCommand, `reject-${itemIndex}`, "Reject this video-to-song association")
        : '<p class="empty">Rejection cannot be recorded until current YouTube title/channel evidence exists.</p>';
      return `<article class="card" id="item-${escapeHtml(item.youtubeVideoId)}">
        <header><span class="count">${itemIndex + 1}</span><div><h2>${escapeHtml(item.displayTitle)}</h2><p class="artist">${escapeHtml(item.displayArtist)}</p></div></header>
        <dl><div><dt>Video ID</dt><dd><code>${escapeHtml(item.youtubeVideoId)}</code></dd></div><div><dt>Source</dt><dd>${escapeHtml(item.sourcePath)}</dd></div>${item.youtube ? `<div><dt>YouTube evidence</dt><dd><a href="https://www.youtube.com/watch?v=${escapeHtml(item.youtubeVideoId)}">${escapeHtml(item.youtube.videoTitle)}</a> · ${escapeHtml(item.youtube.channelTitle)}</dd></div>` : ""}</dl>
        <section class="conflict" aria-labelledby="reason-${itemIndex}"><h3 id="reason-${itemIndex}">${escapeHtml(item.reasonTitle)}</h3><p><code>${escapeHtml(item.reason)}</code></p><p>${escapeHtml(item.reasonDetail)}</p></section>
        <details><summary>Apple identity evidence (${item.appleCandidates.length})</summary>${candidateRows(item)}</details>
        <details><summary>MusicBrainz release evidence (${item.musicBrainzMatches.length})</summary>${recordingRows(item)}</details>
        <section class="decisions"><h3>Manual decision commands</h3><p>Run exactly one command only after comparing the evidence. Approval records the selected evidence option; it does not infer or fetch anything.</p>${commands}${reject}</section>
      </article>`;
    }).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MusiCue pending catalogue review</title><style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#08100e;color:#effaf6}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at top,#17352d,#08100e 46rem);min-height:100vh}main{width:min(76rem,calc(100% - 2rem));margin:auto;padding:3rem 0 6rem}.badge{display:inline-block;border:1px solid #42796b;border-radius:999px;padding:.45rem .75rem;color:#9be4cf}h1{font-size:clamp(2.2rem,7vw,4.8rem);line-height:1;margin:1rem 0}.lede,.meta,.artist,small{color:#aec2bb}.notice,.conflict{border-left:.3rem solid #ffc45c;background:#282216;padding:1rem}.grid{display:grid;gap:1.25rem;margin-top:2rem}.card{border:1px solid #29463f;border-radius:1.1rem;background:#101b19;padding:1.25rem;overflow:hidden}.card header{display:flex;gap:1rem;align-items:center}.count{display:grid;place-items:center;min-width:2.25rem;height:2.25rem;border-radius:50%;background:#24443b;color:#a5ecd7;font-weight:800}h2{margin:0}.artist{margin:.3rem 0 0}dl{display:grid;gap:.5rem;margin:1.25rem 0}dl div{display:grid;grid-template-columns:minmax(7rem,10rem) 1fr;gap:1rem}dt{color:#88b9aa}dd{margin:0;overflow-wrap:anywhere}a{color:#8de2ca}details{margin-top:1rem;border:1px solid #29463f;border-radius:.75rem;padding:.8rem}summary{cursor:pointer;font-weight:700;min-height:2rem}.table-scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;margin-top:1rem}caption{text-align:left;color:#aec2bb;margin-bottom:.5rem}th,td{text-align:left;padding:.7rem;border-bottom:1px solid #29463f;vertical-align:top}.decisions{margin-top:1.25rem}.command{display:grid;grid-template-columns:1fr auto;gap:.6rem;margin-top:.9rem;padding:.85rem;background:#07100e;border-radius:.7rem}.command p{grid-column:1/-1;margin:0;color:#bcd0ca}.command code{overflow-wrap:anywhere}.command button{min-height:48px;border:0;border-radius:.6rem;background:#9be4cf;color:#07100e;padding:.5rem .8rem;font-weight:800;cursor:pointer}.empty{color:#aec2bb}.meta code{overflow-wrap:anywhere}@media(max-width:42rem){.command{grid-template-columns:1fr}.command button{width:100%}dl div{grid-template-columns:1fr;gap:.15rem}}
</style></head><body><main><span class="badge">Offline evidence review</span><h1>Pending catalogue metadata</h1>
<p class="lede">Review recorded YouTube, Apple, and MusicBrainz evidence after listening to the audio. Nothing on this page is an automatic approval.</p>
<p class="notice"><strong>Local and inert:</strong> generating this page does not call the network, run inference, touch a database, or alter catalogue decisions.</p>
<p class="meta">${model.items.length} unresolved · ${model.approvedAlready} approved · ${model.rejectedAlready} rejected · ${model.exactReadyCount} deterministic exact approval(s) available via <code>pnpm library:approve-exact</code><br>Evidence fingerprint: <code>${model.evidenceFingerprint}</code></p>
<div class="grid">${cards}</div></main><script>
for(const button of document.querySelectorAll('[data-copy]')){button.addEventListener('click',async()=>{const target=document.getElementById(button.dataset.copy);if(!target)return;try{await navigator.clipboard.writeText(target.textContent||'');button.textContent='Copied';}catch{const range=document.createRange();range.selectNodeContents(target);const selection=getSelection();selection?.removeAllRanges();selection?.addRange(range);button.textContent='Select and copy';}})}
</script></body></html>`;
}

export type PendingReviewReportResult = {
  status: "created" | "resumed";
  destination: string;
  pagePath: string;
  model: PendingReviewModel;
};

async function prepareReportOutput(input: {
  projectRoot: string;
  outputRoot: string;
  model: PendingReviewModel;
  renameDirectory?: typeof rename;
}): Promise<Omit<PendingReviewReportResult, "model">> {
  const configuredRoot = safeConfiguredPath(input.projectRoot, input.outputRoot);
  await assertNoSymlinkComponents(input.projectRoot, configuredRoot);
  const existingRoot = await lstat(configuredRoot).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (existingRoot?.isSymbolicLink() || (existingRoot && !existingRoot.isDirectory())) {
    throw new Error("Pending-review output root must be a real local directory.");
  }
  await mkdir(configuredRoot, { recursive: true });
  const realProject = await realpath(input.projectRoot);
  const realOutput = await realpath(configuredRoot);
  if (!isContained(realProject, realOutput)) {
    throw new Error("Pending-review output root escaped the real project root.");
  }
  const page = Buffer.from(buildPendingReviewPage(input.model), "utf8");
  const reportFingerprint = hashJson("musicue-pending-review-report-v1", {
    evidenceFingerprint: input.model.evidenceFingerprint,
    pageSha256: sha256(page),
  });
  const destination = path.join(configuredRoot, reportFingerprint);
  const pagePath = path.join(destination, "index.html");
  const existing = await lstat(destination).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error("Existing pending-review report is not a real directory.");
    }
    const current = await readRealContainedFile({
      projectRoot: input.projectRoot,
      containmentRoot: destination,
      filePath: pagePath,
      label: "Existing pending-review page",
    });
    if (!current.equals(page)) throw new Error("Existing pending-review report changed.");
    return { status: "resumed", destination, pagePath };
  }
  const staging = path.join(
    configuredRoot,
    `.${reportFingerprint}.staging-${process.pid}-${randomUUID()}`,
  );
  try {
    await mkdir(staging, { recursive: false });
    await writeFile(path.join(staging, "index.html"), page, { flag: "wx", mode: 0o600 });
    await (input.renameDirectory ?? rename)(staging, destination);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    if (await lstat(destination).then(
      (facts) => !facts.isSymbolicLink() && facts.isDirectory(),
      () => false,
    )) {
      const concurrent = await readRealContainedFile({
        projectRoot: input.projectRoot,
        containmentRoot: destination,
        filePath: pagePath,
        label: "Concurrent pending-review page",
      });
      if (concurrent.equals(page)) return { status: "resumed", destination, pagePath };
    }
    throw error;
  }
  return { status: "created", destination, pagePath };
}

export async function preparePendingReviewReport(
  arguments_: PendingReviewArguments,
  options: { projectRoot?: string; renameDirectory?: typeof rename } = {},
): Promise<PendingReviewReportResult> {
  if (arguments_.mode !== "REPORT") throw new Error("Report generation requires report mode.");
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const evidence = await loadPendingEvidence({ projectRoot, arguments: arguments_ });
  const model = buildPendingReviewModel(evidence, arguments_);
  return {
    ...await prepareReportOutput({
      projectRoot,
      outputRoot: arguments_.outputRoot,
      model,
      renameDirectory: options.renameDirectory,
    }),
    model,
  };
}

function stableSongSlug(videoId: string): string {
  return `youtube-${createHash("sha256").update(videoId, "utf8").digest("hex").slice(0, 24)}`;
}

async function writeReviewedAtomically(input: {
  projectRoot: string;
  configuredPath: string;
  reviewed: ReviewedYouTubeCorpusFile;
  renameFile?: typeof rename;
}): Promise<string> {
  const target = safeConfiguredPath(input.projectRoot, input.configuredPath);
  await assertNoSymlinkComponents(input.projectRoot, target);
  await mkdir(path.dirname(target), { recursive: true });
  const existing = await lstat(target).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (existing?.isSymbolicLink() || (existing && !existing.isFile())) {
    throw new Error("Reviewed catalogue must be a real local file.");
  }
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`,
  );
  const bytes = `${JSON.stringify(input.reviewed, null, 2)}\n`;
  await writeFile(temporary, bytes, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    await (input.renameFile ?? rename)(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  const verifiedBytes = await readRealContainedFile({
    projectRoot: input.projectRoot,
    containmentRoot: path.dirname(target),
    filePath: target,
    label: "Reviewed catalogue",
  });
  const verified = reviewedYouTubeCorpusFileSchema.parse(
    JSON.parse(verifiedBytes.toString("utf8")) as unknown,
  );
  if (JSON.stringify(verified) !== JSON.stringify(input.reviewed)) {
    throw new Error("Reviewed catalogue changed during atomic verification.");
  }
  return target;
}

export type PendingReviewDecisionResult = {
  decision: "APPROVED" | "REJECTED";
  videoId: string;
  reviewedPath: string;
  record: ReviewedYouTubeCorpusRecord;
};

export async function recordPendingReviewDecision(
  arguments_: PendingReviewArguments,
  options: { projectRoot?: string; now?: Date; renameFile?: typeof rename } = {},
): Promise<PendingReviewDecisionResult> {
  if (arguments_.mode === "REPORT") throw new Error("A decision requires approve or reject mode.");
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const evidence = await loadPendingEvidence({
    projectRoot,
    arguments: arguments_,
    ignoreReviewedVideoId: arguments_.videoId,
  });
  const model = buildPendingReviewModel(evidence, arguments_);
  const item = model.items.find((candidate) => candidate.youtubeVideoId === arguments_.videoId);
  if (!item || item.itemFingerprint !== arguments_.itemFingerprint) {
    throw new Error("The pending item is missing or its evidence fingerprint changed; regenerate the report.");
  }
  if (!item.youtube) throw new Error("Current YouTube identity evidence is required to record a decision.");
  const identity = {
    videoId: item.youtube.videoId,
    videoTitle: item.youtube.videoTitle,
    channelId: item.youtube.channelId,
    approvalFingerprint: youtubeApprovalFingerprint({
      videoId: item.youtube.videoId,
      videoTitle: item.youtube.videoTitle,
      channelId: item.youtube.channelId,
    }),
  };
  const base = {
    identity,
    reviewedAt: (options.now ?? new Date()).toISOString(),
    reviewedBy: arguments_.reviewedBy!.trim(),
  };
  let record: ReviewedYouTubeCorpusRecord;
  if (arguments_.mode === "APPROVE") {
    if (!arguments_.confirmAssociation) throw new Error("Approval requires explicit association confirmation.");
    const option = item.approvalOptions.find(
      (candidate) => candidate.fingerprint === arguments_.optionFingerprint,
    );
    if (!option) {
      throw new Error("The approval option is missing or its fingerprint changed; regenerate the report.");
    }
    const appleCandidate = item.appleCandidates.find(
      (candidate) => candidate.apple.trackId === option.appleTrackId,
    );
    const musicBrainzMatch = item.musicBrainzMatches.find(
      (match) => match.recordingId === option.recordingId,
    );
    if (!appleCandidate || !musicBrainzMatch) {
      throw new Error("The selected Apple or MusicBrainz evidence is no longer present; regenerate the report.");
    }
    if (
      option.recordingId !== arguments_.recordingId
      || option.title.normalize("NFKC").trim() !== arguments_.confirmTitle!.normalize("NFKC").trim()
      || option.artist.normalize("NFKC").trim() !== arguments_.confirmArtist!.normalize("NFKC").trim()
      || String(option.releaseYear) !== arguments_.confirmReleaseYear
    ) {
      throw new Error("The explicit title, artist, release year, or MusicBrainz recording confirmation does not match current evidence.");
    }
    record = {
      ...base,
      decision: "APPROVED",
      associationConfirmed: true,
      associationNote: `${arguments_.reviewedBy!.trim()} manually selected MusicBrainz recording ${option.recordingId} from pending item ${item.itemFingerprint}.`,
      evidenceBinding: {
        kind: "MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1",
        appleTrackId: option.appleTrackId,
        musicBrainzRecordingId: option.recordingId,
        pendingItemFingerprint: item.itemFingerprint,
        pendingOptionFingerprint: option.fingerprint,
        selectedEvidenceFingerprint: selectedManualCatalogueEvidenceFingerprint({
          sourceSha256: evidence.inventory.entries.find(
            (entry) => entry.youtubeVideoId === item.youtubeVideoId,
          )!.source.sha256,
          youtubeApprovalFingerprint: identity.approvalFingerprint,
          appleCandidate,
          musicBrainzMatch,
        }),
      },
      song: {
        slug: stableSongSlug(item.youtubeVideoId),
        title: option.title,
        artist: option.artist,
        album: option.album,
        releaseYear: option.releaseYear,
        releaseYearEvidenceUrl: option.releaseEvidenceUrl,
        titleAliases: [],
        artistAliases: [],
        genres: [option.genre],
        difficulty: "MEDIUM",
      },
    };
  } else {
    record = {
      ...base,
      decision: "REJECTED",
      reason: arguments_.reason!.trim(),
    };
  }
  const reviewed = reviewedYouTubeCorpusFileSchema.parse({
    schemaVersion: 1,
    records: [
      ...evidence.reviewed.records.filter(
        (candidate) => candidate.identity.videoId !== item.youtubeVideoId,
      ),
      record,
    ].sort((left, right) => left.identity.videoId.localeCompare(right.identity.videoId)),
  });
  const reviewedPath = await writeReviewedAtomically({
    projectRoot,
    configuredPath: arguments_.reviewedPath,
    reviewed,
    renameFile: options.renameFile,
  });
  return { decision: record.decision, videoId: item.youtubeVideoId, reviewedPath, record };
}
