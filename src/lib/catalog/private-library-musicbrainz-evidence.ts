import { createHash } from "node:crypto";

import { z } from "zod";

import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  privateLibraryIdentitySuggestionsSchema,
  type IdentitySuggestionCandidate,
  type PrivateLibraryIdentitySuggestions,
} from "@/lib/catalog/private-library-identity-suggestions";
import {
  privateLibraryInventorySchema,
  type PrivateLibraryInventory,
} from "@/lib/catalog/private-library-inventory";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";
import type { PrivateLibraryYouTubeEvidence } from "@/lib/server/private-library-youtube-evidence";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const musicBrainzIdSchema = z.string().uuid();
const httpUrlSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "URL must use HTTP or HTTPS");

/** MusicBrainz documents an average client limit of one request per second. */
export const MUSICBRAINZ_MINIMUM_INTERVAL_MS = 1_000;
export const MUSICBRAINZ_DEFAULT_INTERVAL_MS = 1_100;
export const MUSICBRAINZ_MAXIMUM_SEARCH_LIMIT = 100;
export const MUSICBRAINZ_DEFAULT_SEARCH_LIMIT = 25;
export const MUSICBRAINZ_DEFAULT_USER_AGENT =
  "MusiCue/0.1.0 (local private-library metadata utility; https://openai.com/codex/)";

const partialDateSchema = z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u);

function releaseYearFromDate(value: string | undefined): number | null {
  if (!value || !partialDateSchema.safeParse(value).success) return null;
  const year = Number(value.slice(0, 4));
  return Number.isInteger(year) && year >= 1000 && year <= 3000 ? year : null;
}

const rawArtistCreditSchema = z.union([
  z.string().max(500),
  z.object({
    name: z.string().trim().min(1).max(500).optional(),
    joinphrase: z.string().max(100).optional(),
    artist: z.object({
      id: musicBrainzIdSchema,
      name: z.string().trim().min(1).max(500),
    }).passthrough(),
  }).passthrough(),
]);

const rawReleaseSchema = z.object({
  "release-group": z.object({ id: musicBrainzIdSchema }).passthrough().optional(),
}).passthrough();

const rawRecordingSchema = z.object({
  id: musicBrainzIdSchema,
  score: z.union([z.string().regex(/^\d{1,3}$/u), z.number().int().min(0).max(100)]),
  title: z.string().trim().min(1).max(500),
  "artist-credit": z.array(rawArtistCreditSchema).min(1),
  "first-release-date": z.string().max(10).optional(),
  releases: z.array(rawReleaseSchema).optional(),
}).passthrough();

const rawSearchResponseSchema = z.object({
  recordings: z.array(z.unknown()),
}).passthrough();

export const musicBrainzRecordingSchema = z.object({
  recordingId: musicBrainzIdSchema,
  title: z.string().trim().min(1).max(500),
  artistCredit: z.string().trim().min(1).max(1_000),
  score: z.number().int().min(0).max(100),
  firstReleaseDate: partialDateSchema.nullable(),
  firstReleaseYear: z.number().int().min(1000).max(3000).nullable(),
  releaseGroupIds: z.array(musicBrainzIdSchema),
  evidenceUrl: httpUrlSchema,
}).strict().superRefine((recording, context) => {
  const expectedYear = recording.firstReleaseDate === null
    ? null
    : releaseYearFromDate(recording.firstReleaseDate);
  if (expectedYear !== recording.firstReleaseYear) {
    context.addIssue({
      code: "custom",
      path: ["firstReleaseYear"],
      message: "MusicBrainz first-release year must be derived from its first-release date.",
    });
  }
  const expectedUrl = `https://musicbrainz.org/recording/${recording.recordingId}`;
  if (recording.evidenceUrl !== expectedUrl) {
    context.addIssue({
      code: "custom",
      path: ["evidenceUrl"],
      message: "MusicBrainz evidence URL must point to the allowlisted recording ID.",
    });
  }
  if (new Set(recording.releaseGroupIds).size !== recording.releaseGroupIds.length) {
    context.addIssue({
      code: "custom",
      path: ["releaseGroupIds"],
      message: "MusicBrainz release-group IDs must be unique.",
    });
  }
});

export type MusicBrainzRecording = z.infer<typeof musicBrainzRecordingSchema>;

function joinedArtistCredit(
  credits: z.infer<typeof rawArtistCreditSchema>[],
): string {
  return credits.map((credit) => {
    if (typeof credit === "string") return credit;
    return `${credit.name ?? credit.artist.name}${credit.joinphrase ?? ""}`;
  }).join("").trim();
}

export function parseMusicBrainzRecordingSearchResponse(input: unknown): MusicBrainzRecording[] {
  const response = rawSearchResponseSchema.parse(input);
  const recordings: MusicBrainzRecording[] = [];
  for (const raw of response.recordings) {
    const parsed = rawRecordingSchema.safeParse(raw);
    if (!parsed.success) continue;
    const score = Number(parsed.data.score);
    if (!Number.isInteger(score) || score < 0 || score > 100) continue;
    const artistCredit = joinedArtistCredit(parsed.data["artist-credit"]);
    if (!artistCredit) continue;
    const rawDate = parsed.data["first-release-date"];
    const firstReleaseYear = releaseYearFromDate(rawDate);
    const firstReleaseDate = firstReleaseYear === null ? null : rawDate ?? null;
    const releaseGroupIds = [...new Set(
      (parsed.data.releases ?? [])
        .map((release) => release["release-group"]?.id)
        .filter((value): value is string => value !== undefined),
    )].sort();
    recordings.push(musicBrainzRecordingSchema.parse({
      recordingId: parsed.data.id,
      title: parsed.data.title,
      artistCredit,
      score,
      firstReleaseDate,
      firstReleaseYear,
      releaseGroupIds,
      evidenceUrl: `https://musicbrainz.org/recording/${parsed.data.id}`,
    }));
  }
  return recordings;
}

export type MusicBrainzSearchClient = {
  searchRecording: (input: {
    title: string;
    artist: string;
    limit: number;
  }) => Promise<{ fetchedAt: string; recordings: MusicBrainzRecording[] }>;
};

export type MusicBrainzSearchClientOptions = {
  fetcher?: typeof fetch;
  clock?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  minimumIntervalMs?: number;
  timeoutMs?: number;
  userAgent?: string;
};

const sleepFor = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function validateSearchLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MUSICBRAINZ_MAXIMUM_SEARCH_LIMIT) {
    throw new Error(
      `MusicBrainz search limit must be between 1 and ${MUSICBRAINZ_MAXIMUM_SEARCH_LIMIT}.`,
    );
  }
}

function luceneQuoted(value: string): string {
  return value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

/**
 * Rate-limited client for the official MusicBrainz Web Service v2 recording
 * search endpoint. Raw responses are reduced to the allowlist above.
 * @see https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting
 * @see https://musicbrainz.org/doc/MusicBrainz_API/Search
 */
export function createMusicBrainzSearchClient(
  options: MusicBrainzSearchClientOptions = {},
): MusicBrainzSearchClient {
  const fetcher = options.fetcher ?? fetch;
  const clock = options.clock ?? (() => new Date());
  const sleep = options.sleep ?? sleepFor;
  const minimumIntervalMs = options.minimumIntervalMs ?? MUSICBRAINZ_DEFAULT_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const userAgent = options.userAgent ?? MUSICBRAINZ_DEFAULT_USER_AGENT;
  if (minimumIntervalMs < MUSICBRAINZ_MINIMUM_INTERVAL_MS) {
    throw new Error(
      `MusicBrainz live requests must be spaced by at least ${MUSICBRAINZ_MINIMUM_INTERVAL_MS} ms.`,
    );
  }
  if (userAgent.length < 20 || !userAgent.includes("/") || !userAgent.includes("(")) {
    throw new Error("MusicBrainz requires a descriptive application/version User-Agent with contact information.");
  }
  let previousRequestStartedAt: number | null = null;

  return {
    async searchRecording(input) {
      const title = input.title.trim();
      const artist = input.artist.trim();
      if (!title || !artist) throw new Error("MusicBrainz title and artist cannot be empty.");
      validateSearchLimit(input.limit);

      const beforeWait = clock().valueOf();
      if (!Number.isFinite(beforeWait)) throw new Error("MusicBrainz search clock returned an invalid date.");
      if (previousRequestStartedAt !== null) {
        const waitMilliseconds = Math.max(
          0,
          previousRequestStartedAt + minimumIntervalMs - beforeWait,
        );
        if (waitMilliseconds > 0) await sleep(waitMilliseconds);
      }
      const startedAt = clock();
      if (Number.isNaN(startedAt.valueOf())) {
        throw new Error("MusicBrainz search clock returned an invalid date.");
      }
      previousRequestStartedAt = startedAt.valueOf();

      const url = new URL("https://musicbrainz.org/ws/2/recording/");
      url.searchParams.set(
        "query",
        `recording:"${luceneQuoted(title)}" AND artist:"${luceneQuoted(artist)}"`,
      );
      url.searchParams.set("fmt", "json");
      url.searchParams.set("limit", String(input.limit));

      let response: Response;
      try {
        response = await fetcher(url, {
          headers: {
            accept: "application/json",
            "user-agent": userAgent,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new Error("MusicBrainz Web Service request failed; rerun to resume from the last cache entry.", {
          cause: error,
        });
      }
      if (!response.ok) {
        throw new Error(
          `MusicBrainz Web Service returned HTTP ${response.status}; rerun to resume from the last cache entry.`,
        );
      }
      const body = await response.json().catch(() => undefined);
      return {
        fetchedAt: startedAt.toISOString(),
        recordings: parseMusicBrainzRecordingSearchResponse(body),
      };
    },
  };
}

const musicBrainzCacheEntrySchema = z.object({
  key: sha256Schema,
  title: z.string().trim().min(1).max(500),
  artist: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(MUSICBRAINZ_MAXIMUM_SEARCH_LIMIT),
  fetchedAt: z.string().datetime({ offset: true }),
  recordings: z.array(musicBrainzRecordingSchema),
}).strict();

export const musicBrainzSearchCacheSchema = z.object({
  schemaVersion: z.literal(1),
  evidenceType: z.literal("MUSICBRAINZ_RECORDING_SEARCH_CACHE"),
  provider: z.literal("MUSICBRAINZ_WS_2"),
  entries: z.array(musicBrainzCacheEntrySchema),
}).strict().superRefine((cache, context) => {
  const seen = new Set<string>();
  cache.entries.forEach((entry, index) => {
    if (seen.has(entry.key)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "key"],
        message: `Duplicate MusicBrainz cache key: ${entry.key}`,
      });
    }
    seen.add(entry.key);
    if (musicBrainzSearchCacheKey(entry) !== entry.key) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "key"],
        message: "MusicBrainz cache key does not match its title, artist, and limit.",
      });
    }
  });
});

export type MusicBrainzSearchCache = z.infer<typeof musicBrainzSearchCacheSchema>;
export type MusicBrainzSearchCacheEntry = z.infer<typeof musicBrainzCacheEntrySchema>;

export const emptyMusicBrainzSearchCache = (): MusicBrainzSearchCache => ({
  schemaVersion: 1,
  evidenceType: "MUSICBRAINZ_RECORDING_SEARCH_CACHE",
  provider: "MUSICBRAINZ_WS_2",
  entries: [],
});

export function musicBrainzSearchCacheKey(input: {
  title: string;
  artist: string;
  limit: number;
}): string {
  validateSearchLimit(input.limit);
  return createHash("sha256")
    .update("musicue-musicbrainz-recording-search-v1\0", "utf8")
    .update(
      `${input.limit}\0${normalizeCatalogueText(input.title)}\0${normalizeCatalogueText(input.artist)}`,
      "utf8",
    )
    .digest("hex");
}

const matchReasonSchema = z.enum([
  "TITLE_NORMALIZED_EXACT",
  "ARTIST_NORMALIZED_EXACT",
  "FIRST_RELEASE_DATE_PRESENT",
  "FIRST_RELEASE_DATE_MISSING_OR_INVALID",
  "RELEASE_GROUP_PRESENT",
  "RELEASE_GROUP_MISSING",
]);

const musicBrainzMatchSchema = musicBrainzRecordingSchema.extend({
  reasons: z.array(matchReasonSchema).length(4),
}).strict();

export type MusicBrainzReleaseMatch = z.infer<typeof musicBrainzMatchSchema>;

const appleIdentitySchema = z.object({
  trackId: z.number().int().positive().safe(),
  title: z.string().trim().min(1).max(500),
  artist: z.string().trim().min(1).max(500),
}).strict();

const queryEvidenceSchema = z.object({
  cacheKey: sha256Schema,
  title: z.string().trim().min(1).max(500),
  artist: z.string().trim().min(1).max(500),
  fetchedAt: z.string().datetime({ offset: true }),
}).strict();

const selectionReasonSchema = z.enum([
  "ONLY_COMPLETE_EXACT_MATCH",
  "EARLIEST_COMPLETE_FIRST_RELEASE_DATE",
  "HIGHER_SEARCH_SCORE_TIE_BREAK",
  "RECORDING_ID_TIE_BREAK",
]);

const releaseYearChecksSchema = z.object({
  selectedFirstReleaseYear: z.number().int().min(1000).max(3000),
  appleCatalogueYear: z.number().int().min(1000).max(3000),
  selectedVideoUploadYear: z.number().int().min(1000).max(3000),
  passes: z.boolean(),
}).strict().superRefine((checks, context) => {
  const expected = checks.selectedFirstReleaseYear === checks.appleCatalogueYear
    && checks.selectedFirstReleaseYear <= checks.selectedVideoUploadYear;
  if (checks.passes !== expected) {
    context.addIssue({
      code: "custom",
      path: ["passes"],
      message: "Release-year checks require MusicBrainz and Apple year agreement before the selected-video upload.",
    });
  }
});

const releaseEvidenceEntrySchema = z.object({
  youtubeVideoId: youtubeVideoIdSchema,
  sourceSha256: sha256Schema,
  youtubeApprovalFingerprint: sha256Schema,
  status: z.enum([
    "MATCHED",
    "APPLE_IDENTITY_NOT_EXACT",
    "APPLE_IDENTITY_AMBIGUOUS",
    "NO_EXACT_MATCH",
    "EXACT_MATCH_MISSING_RELEASE_DATE",
    "EXACT_MATCH_MISSING_RELEASE_GROUP",
    "EXACT_MATCH_INCOMPLETE",
    "RELEASE_DATE_CONFLICT",
  ]),
  appleIdentity: appleIdentitySchema.nullable(),
  query: queryEvidenceSchema.nullable(),
  matches: z.array(musicBrainzMatchSchema),
  selectedRecordingId: musicBrainzIdSchema.nullable(),
  selectionReasons: z.array(selectionReasonSchema),
  releaseYearChecks: releaseYearChecksSchema.nullable(),
}).strict().superRefine((entry, context) => {
  if (entry.status.startsWith("APPLE_IDENTITY_")) {
    if (
      entry.query !== null
      || entry.matches.length !== 0
      || entry.selectedRecordingId !== null
      || entry.selectionReasons.length !== 0
      || entry.releaseYearChecks !== null
    ) {
      context.addIssue({ code: "custom", message: "Ineligible Apple identities cannot claim MusicBrainz query evidence." });
    }
    return;
  }
  if (entry.appleIdentity === null || entry.query === null) {
    context.addIssue({ code: "custom", message: "MusicBrainz search results require a bound Apple identity and query." });
  }
  if (entry.status === "NO_EXACT_MATCH" && entry.matches.length !== 0) {
    context.addIssue({ code: "custom", message: "No-match MusicBrainz evidence cannot include matches." });
  }
  if (entry.status.startsWith("EXACT_MATCH_") && entry.matches.length === 0) {
    context.addIssue({ code: "custom", message: "Incomplete MusicBrainz evidence requires at least one exact match." });
  }
  const selected = entry.selectedRecordingId === null
    ? null
    : entry.matches.find((match) => match.recordingId === entry.selectedRecordingId) ?? null;
  const selectionExpected = entry.status === "MATCHED" || entry.status === "RELEASE_DATE_CONFLICT";
  if (selectionExpected) {
    const expectedSelection = selectOriginalReleaseMatch(entry.matches);
    if (
      !selected
      || !expectedSelection
      || selected.firstReleaseYear === null
      || selected.releaseGroupIds.length === 0
      || entry.selectionReasons.length === 0
      || entry.releaseYearChecks === null
    ) {
      context.addIssue({ code: "custom", message: "Selected MusicBrainz evidence requires one complete exact recording and audit reasons." });
    }
    if (
      expectedSelection
      && (
        entry.selectedRecordingId !== expectedSelection.selected.recordingId
        || entry.selectionReasons.length !== expectedSelection.reasons.length
        || entry.selectionReasons.some((reason, index) => reason !== expectedSelection.reasons[index])
      )
    ) {
      context.addIssue({ code: "custom", message: "MusicBrainz selection must use the earliest complete date, then score and recording-ID tie-breakers." });
    }
    if (
      selected?.firstReleaseYear !== null
      && selected?.firstReleaseYear !== undefined
      && entry.releaseYearChecks?.selectedFirstReleaseYear !== selected.firstReleaseYear
    ) {
      context.addIssue({ code: "custom", message: "Release-year checks must use the selected MusicBrainz recording year." });
    }
    if (entry.status === "MATCHED" && entry.releaseYearChecks?.passes !== true) {
      context.addIssue({ code: "custom", message: "Matched MusicBrainz evidence must pass release-year bounds." });
    }
    if (entry.status === "RELEASE_DATE_CONFLICT" && entry.releaseYearChecks?.passes !== false) {
      context.addIssue({ code: "custom", message: "Conflicting MusicBrainz evidence must fail release-year bounds." });
    }
  } else if (
    entry.selectedRecordingId !== null
    || entry.selectionReasons.length !== 0
    || entry.releaseYearChecks !== null
  ) {
    context.addIssue({ code: "custom", message: "Unselected MusicBrainz evidence cannot claim selection audit fields." });
  }
});

export const privateLibraryMusicBrainzEvidenceSchema = z.object({
  schemaVersion: z.literal(1),
  evidenceType: z.literal("PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE"),
  provider: z.literal("MUSICBRAINZ_WS_2"),
  generatedAt: z.string().datetime({ offset: true }),
  inventorySha256: sha256Schema,
  youtubeEvidenceSha256: sha256Schema,
  identitySuggestionsSha256: sha256Schema,
  queryLimit: z.number().int().min(1).max(MUSICBRAINZ_MAXIMUM_SEARCH_LIMIT),
  entries: z.array(releaseEvidenceEntrySchema),
  summary: z.object({
    files: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    ambiguous: z.number().int().nonnegative(),
    incomplete: z.number().int().nonnegative(),
    unresolved: z.number().int().nonnegative(),
  }).strict(),
}).strict().superRefine((evidence, context) => {
  const seen = new Set<string>();
  evidence.entries.forEach((entry, index) => {
    if (seen.has(entry.youtubeVideoId)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "youtubeVideoId"],
        message: `Duplicate MusicBrainz evidence video ID: ${entry.youtubeVideoId}`,
      });
    }
    seen.add(entry.youtubeVideoId);
  });
  const expectedSummary = {
    files: evidence.entries.length,
    matched: evidence.entries.filter((entry) => entry.status === "MATCHED").length,
    ambiguous: evidence.entries.filter((entry) => entry.status.includes("AMBIGUOUS")).length,
    incomplete: evidence.entries.filter((entry) => entry.status.startsWith("EXACT_MATCH_")).length,
    unresolved: evidence.entries.filter((entry) => entry.status !== "MATCHED").length,
  };
  for (const [key, value] of Object.entries(expectedSummary)) {
    if (evidence.summary[key as keyof typeof expectedSummary] !== value) {
      context.addIssue({
        code: "custom",
        path: ["summary", key],
        message: `MusicBrainz evidence summary ${key} must equal ${value}.`,
      });
    }
  }
});

export type PrivateLibraryMusicBrainzEvidence = z.infer<
  typeof privateLibraryMusicBrainzEvidenceSchema
>;

function isExactAppleCandidate(candidate: IdentitySuggestionCandidate): boolean {
  return candidate.confidence === "HIGH"
    && candidate.exactAgreement.sourceFilename.title
    && candidate.exactAgreement.sourceFilename.artist
    && candidate.exactAgreement.youtubeVideoTitle?.title === true
    && candidate.exactAgreement.youtubeVideoTitle.artist;
}

function canonicalIdentity(candidate: IdentitySuggestionCandidate): string {
  return `${normalizeCatalogueText(candidate.apple.trackName)}\0${normalizeCatalogueText(candidate.apple.artistName)}`;
}

function selectExactAppleIdentity(
  candidates: readonly IdentitySuggestionCandidate[],
): { status: "NONE" | "AMBIGUOUS" | "EXACT"; candidate?: IdentitySuggestionCandidate } {
  const exact = candidates.filter(isExactAppleCandidate);
  const byIdentity = new Map<string, IdentitySuggestionCandidate[]>();
  for (const candidate of exact) {
    const key = canonicalIdentity(candidate);
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), candidate]);
  }
  if (byIdentity.size === 0) return { status: "NONE" };
  if (byIdentity.size > 1) return { status: "AMBIGUOUS" };
  const candidatesForIdentity = [...byIdentity.values()][0] ?? [];
  const candidate = [...candidatesForIdentity].sort((left, right) =>
    left.apple.releaseDate.localeCompare(right.apple.releaseDate)
      || left.apple.trackId - right.apple.trackId)[0];
  return candidate ? { status: "EXACT", candidate } : { status: "NONE" };
}

function selectFilenameExactAppleIdentity(
  candidates: readonly IdentitySuggestionCandidate[],
): { status: "NONE" | "AMBIGUOUS" | "EXACT"; candidate?: IdentitySuggestionCandidate } {
  const exact = candidates.filter((candidate) =>
    candidate.exactAgreement.sourceFilename.title
    && candidate.exactAgreement.sourceFilename.artist);
  const byIdentity = new Map<string, IdentitySuggestionCandidate[]>();
  for (const candidate of exact) {
    const key = canonicalIdentity(candidate);
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), candidate]);
  }
  if (byIdentity.size === 0) return { status: "NONE" };
  if (byIdentity.size > 1) return { status: "AMBIGUOUS" };
  const candidatesForIdentity = [...byIdentity.values()][0] ?? [];
  const candidate = [...candidatesForIdentity].sort((left, right) =>
    left.apple.releaseDate.localeCompare(right.apple.releaseDate)
      || left.apple.trackId - right.apple.trackId)[0];
  return candidate ? { status: "EXACT", candidate } : { status: "NONE" };
}

function exactMusicBrainzMatch(
  recording: MusicBrainzRecording,
  candidate: IdentitySuggestionCandidate,
): MusicBrainzReleaseMatch | null {
  const titleExact = normalizeCatalogueText(recording.title)
    === normalizeCatalogueText(candidate.apple.trackName);
  const artistExact = normalizeCatalogueText(recording.artistCredit)
    === normalizeCatalogueText(candidate.apple.artistName);
  if (!titleExact || !artistExact) return null;
  return musicBrainzMatchSchema.parse({
    ...recording,
    reasons: [
      "TITLE_NORMALIZED_EXACT",
      "ARTIST_NORMALIZED_EXACT",
      recording.firstReleaseYear === null
        ? "FIRST_RELEASE_DATE_MISSING_OR_INVALID"
        : "FIRST_RELEASE_DATE_PRESENT",
      recording.releaseGroupIds.length === 0
        ? "RELEASE_GROUP_MISSING"
        : "RELEASE_GROUP_PRESENT",
    ],
  });
}

function partialDateSortKey(value: string): number {
  const [year, month = "1", day = "1"] = value.split("-");
  return Number(year) * 10_000 + Number(month) * 100 + Number(day);
}

function selectOriginalReleaseMatch(
  matches: readonly MusicBrainzReleaseMatch[],
): { selected: MusicBrainzReleaseMatch; reasons: z.infer<typeof selectionReasonSchema>[] } | null {
  const complete = matches
    .filter((match) => match.firstReleaseDate !== null
      && match.firstReleaseYear !== null
      && match.releaseGroupIds.length > 0)
    .sort((left, right) => {
      const dateDifference = partialDateSortKey(left.firstReleaseDate as string)
        - partialDateSortKey(right.firstReleaseDate as string);
      return dateDifference
        || right.score - left.score
        || left.recordingId.localeCompare(right.recordingId);
    });
  const selected = complete[0];
  if (!selected) return null;
  if (complete.length === 1) {
    return { selected, reasons: ["ONLY_COMPLETE_EXACT_MATCH"] };
  }
  const reasons: z.infer<typeof selectionReasonSchema>[] = [
    "EARLIEST_COMPLETE_FIRST_RELEASE_DATE",
  ];
  const runnerUp = complete[1] as MusicBrainzReleaseMatch;
  if (
    partialDateSortKey(selected.firstReleaseDate as string)
    === partialDateSortKey(runnerUp.firstReleaseDate as string)
  ) {
    reasons.push(selected.score !== runnerUp.score
      ? "HIGHER_SEARCH_SCORE_TIE_BREAK"
      : "RECORDING_ID_TIE_BREAK");
  }
  return { selected, reasons };
}

export type BuildMusicBrainzEvidenceOptions = {
  inventory: PrivateLibraryInventory;
  inventorySha256: string;
  youtubeEvidence: PrivateLibraryYouTubeEvidence;
  youtubeEvidenceSha256: string;
  suggestions: PrivateLibraryIdentitySuggestions;
  identitySuggestionsSha256: string;
  cache?: MusicBrainzSearchCache;
  client: MusicBrainzSearchClient;
  queryLimit?: number;
  refresh?: boolean;
  clock?: () => Date;
  onCacheChanged?: (cache: MusicBrainzSearchCache) => Promise<void>;
};

export type PrefetchMusicBrainzEvidenceOptions = {
  inventory: PrivateLibraryInventory;
  inventorySha256: string;
  suggestions: PrivateLibraryIdentitySuggestions;
  cache?: MusicBrainzSearchCache;
  client: MusicBrainzSearchClient;
  queryLimit?: number;
  refresh?: boolean;
  onCacheChanged?: (cache: MusicBrainzSearchCache) => Promise<void>;
};

/**
 * Warms only the provider-neutral query cache from unique, exact
 * source-filename + Apple identities. It deliberately cannot emit approval
 * evidence because selected-video identity is not an input to this function.
 */
export async function prefetchPrivateLibraryMusicBrainzEvidence(
  options: PrefetchMusicBrainzEvidenceOptions,
): Promise<{
  cache: MusicBrainzSearchCache;
  eligibleFiles: number;
  ambiguousFiles: number;
  unmatchedFiles: number;
  liveRequests: number;
}> {
  const inventory = privateLibraryInventorySchema.parse(options.inventory);
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(options.suggestions);
  const inventorySha256 = sha256Schema.parse(options.inventorySha256);
  if (suggestions.inventorySha256 !== inventorySha256) {
    throw new Error("Apple identity suggestions are not bound to the current inventory.");
  }
  const queryLimit = options.queryLimit ?? MUSICBRAINZ_DEFAULT_SEARCH_LIMIT;
  validateSearchLimit(queryLimit);
  const cache = musicBrainzSearchCacheSchema.parse(options.cache ?? emptyMusicBrainzSearchCache());
  const cacheByKey = new Map(cache.entries.map((entry) => [entry.key, entry] as const));
  const refreshedThisRun = new Set<string>();
  const inventoryById = new Map(inventory.entries.map((entry) => [entry.youtubeVideoId, entry] as const));
  const seenSuggestionIds = new Set<string>();
  let eligibleFiles = 0;
  let ambiguousFiles = 0;
  let unmatchedFiles = 0;
  let liveRequests = 0;

  for (const suggestion of suggestions.entries) {
    if (seenSuggestionIds.has(suggestion.youtubeVideoId)) {
      throw new Error(`Identity suggestions contain duplicate entry ${suggestion.youtubeVideoId}.`);
    }
    seenSuggestionIds.add(suggestion.youtubeVideoId);
    const inventoryEntry = inventoryById.get(suggestion.youtubeVideoId);
    if (!inventoryEntry || inventoryEntry.source.sha256 !== suggestion.sourceSha256) {
      throw new Error(`Source hash changed for ${suggestion.youtubeVideoId}.`);
    }
    const selection = selectFilenameExactAppleIdentity(suggestion.candidates);
    if (selection.status === "AMBIGUOUS") {
      ambiguousFiles += 1;
      continue;
    }
    if (selection.status !== "EXACT" || !selection.candidate) {
      unmatchedFiles += 1;
      continue;
    }
    eligibleFiles += 1;
    const title = selection.candidate.apple.trackName;
    const artist = selection.candidate.apple.artistName;
    const key = musicBrainzSearchCacheKey({ title, artist, limit: queryLimit });
    let cached = cacheByKey.get(key);
    if (!cached || (options.refresh && !refreshedThisRun.has(key))) {
      const response = await options.client.searchRecording({ title, artist, limit: queryLimit });
      cached = musicBrainzCacheEntrySchema.parse({
        key,
        title,
        artist,
        limit: queryLimit,
        fetchedAt: response.fetchedAt,
        recordings: response.recordings,
      });
      cacheByKey.set(key, cached);
      refreshedThisRun.add(key);
      liveRequests += 1;
      if (options.onCacheChanged) {
        await options.onCacheChanged(musicBrainzSearchCacheSchema.parse({
          ...cache,
          entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
        }));
      }
    }
  }
  if (seenSuggestionIds.size !== inventory.entries.length) {
    throw new Error("Identity suggestions do not cover every current inventory entry.");
  }
  return {
    cache: musicBrainzSearchCacheSchema.parse({
      ...cache,
      entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
    }),
    eligibleFiles,
    ambiguousFiles,
    unmatchedFiles,
    liveRequests,
  };
}

export async function buildPrivateLibraryMusicBrainzEvidence(
  options: BuildMusicBrainzEvidenceOptions,
): Promise<{
  evidence: PrivateLibraryMusicBrainzEvidence;
  cache: MusicBrainzSearchCache;
}> {
  const inventory = privateLibraryInventorySchema.parse(options.inventory);
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse(options.suggestions);
  const inventorySha256 = sha256Schema.parse(options.inventorySha256);
  const youtubeEvidenceSha256 = sha256Schema.parse(options.youtubeEvidenceSha256);
  const identitySuggestionsSha256 = sha256Schema.parse(options.identitySuggestionsSha256);
  if (options.youtubeEvidence.inventorySha256 !== inventorySha256) {
    throw new Error("YouTube evidence was not generated from this exact inventory file.");
  }
  if (
    suggestions.inventorySha256 !== inventorySha256
    || suggestions.youtubeEvidenceSha256 !== youtubeEvidenceSha256
  ) {
    throw new Error("Apple identity suggestions are not bound to the current inventory and YouTube evidence.");
  }
  const queryLimit = options.queryLimit ?? MUSICBRAINZ_DEFAULT_SEARCH_LIMIT;
  validateSearchLimit(queryLimit);
  const generatedAtDate = (options.clock ?? (() => new Date()))();
  if (Number.isNaN(generatedAtDate.valueOf())) throw new Error("MusicBrainz evidence clock returned an invalid date.");

  const cache = musicBrainzSearchCacheSchema.parse(options.cache ?? emptyMusicBrainzSearchCache());
  const cacheByKey = new Map(cache.entries.map((entry) => [entry.key, entry] as const));
  const refreshedThisRun = new Set<string>();
  const inventoryById = new Map(inventory.entries.map((entry) => [entry.youtubeVideoId, entry] as const));
  const youtubeById = new Map(options.youtubeEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const));
  const resultEntries: PrivateLibraryMusicBrainzEvidence["entries"] = [];
  const seenSuggestionIds = new Set<string>();

  for (const suggestion of suggestions.entries) {
    if (seenSuggestionIds.has(suggestion.youtubeVideoId)) {
      throw new Error(`Identity suggestions contain duplicate entry ${suggestion.youtubeVideoId}.`);
    }
    seenSuggestionIds.add(suggestion.youtubeVideoId);
    const inventoryEntry = inventoryById.get(suggestion.youtubeVideoId);
    const youtubeEntry = youtubeById.get(suggestion.youtubeVideoId);
    if (!inventoryEntry || !youtubeEntry) {
      throw new Error(`Evidence is missing inventory entry ${suggestion.youtubeVideoId}.`);
    }
    if (
      suggestion.sourceSha256 !== inventoryEntry.source.sha256
      || youtubeEntry.source.sha256 !== inventoryEntry.source.sha256
    ) {
      throw new Error(`Source hash changed for ${suggestion.youtubeVideoId}.`);
    }
    if (
      suggestion.youtubeEvidenceStatus !== "BOUND"
      || suggestion.youtubeApprovalFingerprint === null
      || youtubeEntry.youtube === null
    ) {
      throw new Error(`YouTube-bound identity evidence is required for ${suggestion.youtubeVideoId}.`);
    }
    const currentFingerprint = youtubeApprovalFingerprint({
      videoId: youtubeEntry.youtube.videoId,
      videoTitle: youtubeEntry.youtube.videoTitle,
      channelId: youtubeEntry.youtube.channelId,
    });
    if (suggestion.youtubeApprovalFingerprint !== currentFingerprint) {
      throw new Error(`Selected-video identity changed for ${suggestion.youtubeVideoId}.`);
    }

    const identitySelection = selectExactAppleIdentity(suggestion.candidates);
    const base = {
      youtubeVideoId: suggestion.youtubeVideoId,
      sourceSha256: suggestion.sourceSha256,
      youtubeApprovalFingerprint: suggestion.youtubeApprovalFingerprint,
    };
    if (identitySelection.status !== "EXACT" || !identitySelection.candidate) {
      resultEntries.push({
        ...base,
        status: identitySelection.status === "AMBIGUOUS"
          ? "APPLE_IDENTITY_AMBIGUOUS"
          : "APPLE_IDENTITY_NOT_EXACT",
        appleIdentity: null,
        query: null,
        matches: [],
        selectedRecordingId: null,
        selectionReasons: [],
        releaseYearChecks: null,
      });
      continue;
    }

    const candidate = identitySelection.candidate;
    const title = candidate.apple.trackName;
    const artist = candidate.apple.artistName;
    const key = musicBrainzSearchCacheKey({ title, artist, limit: queryLimit });
    let cached = cacheByKey.get(key);
    if (!cached || (options.refresh && !refreshedThisRun.has(key))) {
      const response = await options.client.searchRecording({ title, artist, limit: queryLimit });
      cached = musicBrainzCacheEntrySchema.parse({
        key,
        title,
        artist,
        limit: queryLimit,
        fetchedAt: response.fetchedAt,
        recordings: response.recordings,
      });
      cacheByKey.set(key, cached);
      refreshedThisRun.add(key);
      if (options.onCacheChanged) {
        await options.onCacheChanged(musicBrainzSearchCacheSchema.parse({
          ...cache,
          entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
        }));
      }
    }
    const matches = cached.recordings
      .map((recording) => exactMusicBrainzMatch(recording, candidate))
      .filter((match): match is MusicBrainzReleaseMatch => match !== null)
      .sort((left, right) => left.recordingId.localeCompare(right.recordingId));
    const selection = selectOriginalReleaseMatch(matches);
    let status: PrivateLibraryMusicBrainzEvidence["entries"][number]["status"];
    if (matches.length === 0) status = "NO_EXACT_MATCH";
    else if (!selection && matches.every((match) => match.firstReleaseYear === null)) {
      status = "EXACT_MATCH_MISSING_RELEASE_DATE";
    } else if (!selection && matches.every((match) => match.releaseGroupIds.length === 0)) {
      status = "EXACT_MATCH_MISSING_RELEASE_GROUP";
    } else if (!selection) status = "EXACT_MATCH_INCOMPLETE";
    else {
      const appleCatalogueYear = Number(candidate.apple.releaseDate.slice(0, 4));
      const selectedVideoUploadYear = Number(youtubeEntry.youtube.publishedAt.slice(0, 4));
      const selectedFirstReleaseYear = selection.selected.firstReleaseYear as number;
      status = selectedFirstReleaseYear === appleCatalogueYear
        && selectedFirstReleaseYear <= selectedVideoUploadYear
        ? "MATCHED"
        : "RELEASE_DATE_CONFLICT";
    }
    const releaseYearChecks = selection ? {
      selectedFirstReleaseYear: selection.selected.firstReleaseYear as number,
      appleCatalogueYear: Number(candidate.apple.releaseDate.slice(0, 4)),
      selectedVideoUploadYear: Number(youtubeEntry.youtube.publishedAt.slice(0, 4)),
      passes: status === "MATCHED",
    } : null;

    resultEntries.push({
      ...base,
      status,
      appleIdentity: {
        trackId: candidate.apple.trackId,
        title,
        artist,
      },
      query: {
        cacheKey: key,
        title,
        artist,
        fetchedAt: cached.fetchedAt,
      },
      matches,
      selectedRecordingId: selection?.selected.recordingId ?? null,
      selectionReasons: selection?.reasons ?? [],
      releaseYearChecks,
    });
  }

  if (resultEntries.length !== inventory.entries.length) {
    throw new Error("Identity suggestions do not cover every current inventory entry.");
  }
  const finalCache = musicBrainzSearchCacheSchema.parse({
    ...cache,
    entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
  });
  const evidence = privateLibraryMusicBrainzEvidenceSchema.parse({
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE",
    provider: "MUSICBRAINZ_WS_2",
    generatedAt: generatedAtDate.toISOString(),
    inventorySha256,
    youtubeEvidenceSha256,
    identitySuggestionsSha256,
    queryLimit,
    entries: resultEntries,
    summary: {
      files: resultEntries.length,
      matched: resultEntries.filter((entry) => entry.status === "MATCHED").length,
      ambiguous: resultEntries.filter((entry) => entry.status.includes("AMBIGUOUS")).length,
      incomplete: resultEntries.filter((entry) => entry.status.startsWith("EXACT_MATCH_")).length,
      unresolved: resultEntries.filter((entry) => entry.status !== "MATCHED").length,
    },
  });
  return { evidence, cache: finalCache };
}
