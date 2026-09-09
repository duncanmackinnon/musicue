import { createHash } from "node:crypto";
import path from "node:path";

import { z } from "zod";

import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import {
  privateLibraryInventorySchema,
  type PrivateLibraryInventory,
} from "@/lib/catalog/private-library-inventory";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";

const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const httpUrlSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}, "URL must use HTTP or HTTPS");

export const APPLE_ITUNES_MINIMUM_INTERVAL_MS = 3_100;
export const APPLE_ITUNES_MAXIMUM_LIMIT = 25;

export const appleItunesSongSchema = z.object({
  trackId: z.number().int().positive().safe(),
  trackName: z.string().trim().min(1).max(500),
  artistName: z.string().trim().min(1).max(500),
  collectionName: z.string().trim().min(1).max(500).nullable(),
  releaseDate: z.string().datetime({ offset: true }),
  primaryGenreName: z.string().trim().min(1).max(200).nullable(),
  trackViewUrl: httpUrlSchema,
  trackTimeMillis: z.number().int().positive().safe().nullable(),
}).strict();

export type AppleItunesSong = z.infer<typeof appleItunesSongSchema>;

const appleRawSongSchema = z.object({
  kind: z.literal("song"),
  trackId: z.number().int().positive().safe(),
  trackName: z.string().trim().min(1).max(500),
  artistName: z.string().trim().min(1).max(500),
  collectionName: z.string().trim().min(1).max(500).optional(),
  releaseDate: z.string().datetime({ offset: true }),
  primaryGenreName: z.string().trim().min(1).max(200).optional(),
  trackViewUrl: httpUrlSchema,
  trackTimeMillis: z.number().int().positive().safe().optional(),
}).passthrough();

const appleRawResponseSchema = z.object({
  resultCount: z.number().int().nonnegative().safe(),
  results: z.array(z.unknown()),
}).passthrough();

export function parseAppleItunesSearchResponse(input: unknown): AppleItunesSong[] {
  const response = appleRawResponseSchema.parse(input);
  const songs: AppleItunesSong[] = [];
  for (const rawResult of response.results) {
    const parsed = appleRawSongSchema.safeParse(rawResult);
    if (!parsed.success) continue;
    songs.push(appleItunesSongSchema.parse({
      trackId: parsed.data.trackId,
      trackName: parsed.data.trackName,
      artistName: parsed.data.artistName,
      collectionName: parsed.data.collectionName ?? null,
      releaseDate: parsed.data.releaseDate,
      primaryGenreName: parsed.data.primaryGenreName ?? null,
      trackViewUrl: parsed.data.trackViewUrl,
      trackTimeMillis: parsed.data.trackTimeMillis ?? null,
    }));
  }
  return songs;
}

export type AppleItunesSearchClient = {
  search: (term: string, options: { country: string; limit: number }) => Promise<{
    fetchedAt: string;
    songs: AppleItunesSong[];
  }>;
};

export type AppleItunesSearchClientOptions = {
  fetcher?: typeof fetch;
  clock?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  minimumIntervalMs?: number;
  timeoutMs?: number;
};

const sleepFor = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function validateSearchOptions(country: string, limit: number): void {
  if (!/^[A-Z]{2}$/u.test(country)) {
    throw new Error("Apple iTunes country must be a two-letter uppercase country code.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > APPLE_ITUNES_MAXIMUM_LIMIT) {
    throw new Error(`Apple iTunes search limit must be between 1 and ${APPLE_ITUNES_MAXIMUM_LIMIT}.`);
  }
}

/**
 * Small, rate-limited client for Apple's public iTunes Search API. Only the
 * song evidence fields above survive parsing; previews and artwork are never
 * retained by the private-library pipeline.
 * @see https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html
 */
export function createAppleItunesSearchClient(
  options: AppleItunesSearchClientOptions = {},
): AppleItunesSearchClient {
  const fetcher = options.fetcher ?? fetch;
  const clock = options.clock ?? (() => new Date());
  const sleep = options.sleep ?? sleepFor;
  const minimumIntervalMs = options.minimumIntervalMs ?? APPLE_ITUNES_MINIMUM_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (minimumIntervalMs < APPLE_ITUNES_MINIMUM_INTERVAL_MS) {
    throw new Error(
      `Apple iTunes live requests must be spaced by at least ${APPLE_ITUNES_MINIMUM_INTERVAL_MS} ms.`,
    );
  }
  let previousRequestStartedAt: number | null = null;

  return {
    async search(term, searchOptions) {
      const trimmedTerm = term.trim();
      if (!trimmedTerm) throw new Error("Apple iTunes search term cannot be empty.");
      validateSearchOptions(searchOptions.country, searchOptions.limit);

      const nowBeforeWait = clock().valueOf();
      if (!Number.isFinite(nowBeforeWait)) throw new Error("Apple search clock returned an invalid date.");
      if (previousRequestStartedAt !== null) {
        const waitMilliseconds = Math.max(
          0,
          previousRequestStartedAt + minimumIntervalMs - nowBeforeWait,
        );
        if (waitMilliseconds > 0) await sleep(waitMilliseconds);
      }
      const startedAt = clock();
      if (Number.isNaN(startedAt.valueOf())) throw new Error("Apple search clock returned an invalid date.");
      previousRequestStartedAt = startedAt.valueOf();

      const url = new URL("https://itunes.apple.com/search");
      url.searchParams.set("term", trimmedTerm);
      url.searchParams.set("country", searchOptions.country);
      url.searchParams.set("media", "music");
      url.searchParams.set("entity", "song");
      url.searchParams.set("limit", String(searchOptions.limit));

      let response: Response;
      try {
        response = await fetcher(url, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new Error("Apple iTunes Search API request failed.", { cause: error });
      }
      if (!response.ok) {
        throw new Error(`Apple iTunes Search API returned HTTP ${response.status}.`);
      }
      const body = await response.json().catch(() => undefined);
      return {
        fetchedAt: startedAt.toISOString(),
        songs: parseAppleItunesSearchResponse(body),
      };
    },
  };
}

const queryOriginSchema = z.enum(["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"]);
export type IdentitySuggestionQueryOrigin = z.infer<typeof queryOriginSchema>;

const appleSearchCacheEntrySchema = z.object({
  key: sha256Schema,
  country: z.string().regex(/^[A-Z]{2}$/u),
  limit: z.number().int().min(1).max(APPLE_ITUNES_MAXIMUM_LIMIT),
  term: z.string().trim().min(1).max(2_000),
  fetchedAt: z.string().datetime({ offset: true }),
  songs: z.array(appleItunesSongSchema),
}).strict();

export const appleSearchCacheSchema = z.object({
  schemaVersion: z.literal(1),
  evidenceType: z.literal("APPLE_ITUNES_SEARCH_CACHE"),
  provider: z.literal("APPLE_ITUNES_SEARCH_API"),
  entries: z.array(appleSearchCacheEntrySchema),
}).strict().superRefine((cache, context) => {
  const seen = new Set<string>();
  cache.entries.forEach((entry, index) => {
    if (seen.has(entry.key)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "key"],
        message: `Duplicate Apple search cache key: ${entry.key}`,
      });
    }
    seen.add(entry.key);
    if (appleSearchCacheKey(entry) !== entry.key) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "key"],
        message: "Apple search cache key does not match its country, limit, and term.",
      });
    }
  });
});

export type AppleSearchCache = z.infer<typeof appleSearchCacheSchema>;
export type AppleSearchCacheEntry = z.infer<typeof appleSearchCacheEntrySchema>;

export const emptyAppleSearchCache = (): AppleSearchCache => ({
  schemaVersion: 1,
  evidenceType: "APPLE_ITUNES_SEARCH_CACHE",
  provider: "APPLE_ITUNES_SEARCH_API",
  entries: [],
});

export function appleSearchCacheKey(input: {
  country: string;
  limit: number;
  term: string;
}): string {
  const normalizedTerm = normalizeCatalogueText(input.term);
  return createHash("sha256")
    .update("musicue-apple-itunes-search-v1\0", "utf8")
    .update(`${input.country}\0${input.limit}\0${normalizedTerm}`, "utf8")
    .digest("hex");
}

const suggestionReasonSchema = z.enum([
  "TITLE_EXACT_IN_SOURCE_FILENAME",
  "ARTIST_EXACT_IN_SOURCE_FILENAME",
  "TITLE_EXACT_IN_YOUTUBE_TITLE",
  "ARTIST_EXACT_IN_YOUTUBE_TITLE",
  "TITLE_NOT_EXACT_IN_SOURCE_FILENAME",
  "ARTIST_NOT_EXACT_IN_SOURCE_FILENAME",
  "TITLE_NOT_EXACT_IN_YOUTUBE_TITLE",
  "ARTIST_NOT_EXACT_IN_YOUTUBE_TITLE",
  "YOUTUBE_EVIDENCE_PENDING",
]);

export type IdentitySuggestionReason = z.infer<typeof suggestionReasonSchema>;

const exactAgreementSchema = z.object({
  sourceFilename: z.object({ title: z.boolean(), artist: z.boolean() }).strict(),
  youtubeVideoTitle: z.object({ title: z.boolean(), artist: z.boolean() }).strict().nullable(),
}).strict();

export const identitySuggestionCandidateSchema = z.object({
  apple: appleItunesSongSchema,
  evidenceUrl: httpUrlSchema,
  suggestedReleaseYear: z.number().int().min(1000).max(3000),
  releaseYearEvidence: z.object({
    kind: z.literal("APPLE_CATALOG_RELEASE_DATE"),
    releaseDate: z.string().datetime({ offset: true }),
    warning: z.literal("CATALOG_DATE_REQUIRES_REVIEW"),
  }).strict(),
  confidence: z.enum(["HIGH", "MEDIUM", "LOW", "NONE"]),
  score: z.number().int().min(0).max(100),
  reasons: z.array(suggestionReasonSchema).min(3).max(4),
  exactAgreement: exactAgreementSchema,
  discoveredBy: z.array(queryOriginSchema).min(1),
  reviewRequired: z.literal(true),
}).strict();

export type IdentitySuggestionCandidate = z.infer<
  typeof identitySuggestionCandidateSchema
>;

const suggestionQuerySchema = z.object({
  term: z.string().trim().min(1).max(2_000),
  origins: z.array(queryOriginSchema).min(1),
  cacheKey: sha256Schema,
  fetchedAt: z.string().datetime({ offset: true }),
}).strict();

const suggestionEntrySchema = z.object({
  youtubeVideoId: youtubeVideoIdSchema,
  sourceSha256: sha256Schema,
  youtubeApprovalFingerprint: sha256Schema.nullable(),
  youtubeEvidenceStatus: z.enum(["BOUND", "PENDING"]),
  status: z.enum(["SUGGESTIONS_READY", "NO_MATCHES"]),
  queries: z.array(suggestionQuerySchema),
  candidates: z.array(identitySuggestionCandidateSchema),
}).strict().superRefine((entry, context) => {
  if (entry.youtubeEvidenceStatus === "PENDING") {
    if (entry.youtubeApprovalFingerprint !== null) {
      context.addIssue({
        code: "custom",
        message: "Entries pending YouTube evidence cannot have an approval fingerprint.",
      });
    }
    if (entry.queries.some((query) => query.origins.includes("YOUTUBE_VIDEO_TITLE"))) {
      context.addIssue({
        code: "custom",
        message: "Entries pending YouTube evidence cannot claim a YouTube-title search.",
      });
    }
  } else if (entry.youtubeApprovalFingerprint === null) {
    context.addIssue({
      code: "custom",
      message: "YouTube-bound entries require an approval fingerprint.",
    });
  }
  if (entry.queries.length === 0) {
    context.addIssue({ code: "custom", message: "Every entry requires filename query evidence." });
  }
  if (entry.status === "SUGGESTIONS_READY" && entry.candidates.length === 0) {
    context.addIssue({ code: "custom", message: "Ready entries require at least one candidate." });
  }
  if (entry.status === "NO_MATCHES" && entry.candidates.length !== 0) {
    context.addIssue({ code: "custom", message: "No-match entries cannot contain candidates." });
  }
});

export const privateLibraryIdentitySuggestionsSchema = z.object({
  schemaVersion: z.literal(1),
  evidenceType: z.literal("PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS"),
  provider: z.literal("APPLE_ITUNES_SEARCH_API"),
  inventorySha256: sha256Schema,
  youtubeEvidenceSha256: sha256Schema.nullable(),
  country: z.string().regex(/^[A-Z]{2}$/u),
  queryLimit: z.number().int().min(1).max(APPLE_ITUNES_MAXIMUM_LIMIT),
  entries: z.array(suggestionEntrySchema),
  summary: z.object({
    files: z.number().int().nonnegative(),
    searched: z.number().int().nonnegative(),
    pendingYouTubeEvidence: z.number().int().nonnegative(),
    withSuggestions: z.number().int().nonnegative(),
    highConfidenceCandidates: z.number().int().nonnegative(),
  }).strict(),
}).strict();

export type PrivateLibraryIdentitySuggestions = z.infer<
  typeof privateLibraryIdentitySuggestionsSchema
>;

export type PrivateLibraryYouTubeEvidenceInput = {
  inventorySha256: string;
  entries: Array<{
    youtubeVideoId: string;
    source: { sha256: string };
    youtube: null | {
      videoId: string;
      videoTitle: string;
      channelId: string;
    };
  }>;
};

type DerivedQuery = {
  term: string;
  origins: IdentitySuggestionQueryOrigin[];
};

function filenameSearchTerm(relativePath: string, videoId: string): string {
  const baseName = path.posix.basename(relativePath);
  const extension = path.posix.extname(baseName);
  const stem = baseName.slice(0, baseName.length - extension.length);
  const suffix = `[${videoId}]`;
  return (stem.endsWith(suffix) ? stem.slice(0, -suffix.length) : stem).trim();
}

export function deriveIdentitySearchQueries(input: {
  relativePath: string;
  videoId: string;
  youtubeVideoTitle?: string | null;
}): DerivedQuery[] {
  const candidates: Array<{ term: string; origin: IdentitySuggestionQueryOrigin }> = [{
    term: filenameSearchTerm(input.relativePath, input.videoId),
    origin: "SOURCE_FILENAME",
  }];
  if (input.youtubeVideoTitle?.trim()) {
    candidates.push({
      term: input.youtubeVideoTitle.trim(),
      origin: "YOUTUBE_VIDEO_TITLE",
    });
  }
  const byNormalizedTerm = new Map<string, DerivedQuery>();
  for (const candidate of candidates) {
    const normalized = normalizeCatalogueText(candidate.term);
    if (!normalized) continue;
    const existing = byNormalizedTerm.get(normalized);
    if (existing) existing.origins.push(candidate.origin);
    else byNormalizedTerm.set(normalized, { term: candidate.term, origins: [candidate.origin] });
  }
  return [...byNormalizedTerm.values()];
}

function containsExactTokenPhrase(haystack: string, needle: string): boolean {
  const haystackTokens = normalizeCatalogueText(haystack).split(" ").filter(Boolean);
  const needleTokens = normalizeCatalogueText(needle).split(" ").filter(Boolean);
  if (needleTokens.length === 0 || needleTokens.length > haystackTokens.length) return false;
  for (let index = 0; index <= haystackTokens.length - needleTokens.length; index += 1) {
    if (needleTokens.every((token, offset) => haystackTokens[index + offset] === token)) return true;
  }
  return false;
}

function reason(
  matched: boolean,
  yes: IdentitySuggestionReason,
  no: IdentitySuggestionReason,
): IdentitySuggestionReason {
  return matched ? yes : no;
}

export function scoreIdentitySuggestion(
  song: AppleItunesSong,
  sourceFilenameTerm: string,
  youtubeVideoTitle?: string | null,
): Omit<IdentitySuggestionCandidate, "apple" | "evidenceUrl" | "suggestedReleaseYear" |
  "releaseYearEvidence" | "discoveredBy" | "reviewRequired"> {
  const exactAgreement = {
    sourceFilename: {
      title: containsExactTokenPhrase(sourceFilenameTerm, song.trackName),
      artist: containsExactTokenPhrase(sourceFilenameTerm, song.artistName),
    },
    youtubeVideoTitle: youtubeVideoTitle
      ? {
          title: containsExactTokenPhrase(youtubeVideoTitle, song.trackName),
          artist: containsExactTokenPhrase(youtubeVideoTitle, song.artistName),
        }
      : null,
  };
  const matches = [
    exactAgreement.sourceFilename.title,
    exactAgreement.sourceFilename.artist,
    exactAgreement.youtubeVideoTitle?.title ?? false,
    exactAgreement.youtubeVideoTitle?.artist ?? false,
  ];
  const score = matches.filter(Boolean).length * 25;
  const exactInFilename = exactAgreement.sourceFilename.title && exactAgreement.sourceFilename.artist;
  const exactInYouTube = exactAgreement.youtubeVideoTitle?.title === true
    && exactAgreement.youtubeVideoTitle.artist;
  const confidence = exactInFilename && exactInYouTube
    ? "HIGH"
    : exactInFilename || exactInYouTube
      ? "MEDIUM"
      : score > 0
        ? "LOW"
        : "NONE";
  return {
    confidence,
    score,
    exactAgreement,
    reasons: [
      reason(
        exactAgreement.sourceFilename.title,
        "TITLE_EXACT_IN_SOURCE_FILENAME",
        "TITLE_NOT_EXACT_IN_SOURCE_FILENAME",
      ),
      reason(
        exactAgreement.sourceFilename.artist,
        "ARTIST_EXACT_IN_SOURCE_FILENAME",
        "ARTIST_NOT_EXACT_IN_SOURCE_FILENAME",
      ),
      ...(exactAgreement.youtubeVideoTitle
        ? [
            reason(
              exactAgreement.youtubeVideoTitle.title,
              "TITLE_EXACT_IN_YOUTUBE_TITLE",
              "TITLE_NOT_EXACT_IN_YOUTUBE_TITLE",
            ),
            reason(
              exactAgreement.youtubeVideoTitle.artist,
              "ARTIST_EXACT_IN_YOUTUBE_TITLE",
              "ARTIST_NOT_EXACT_IN_YOUTUBE_TITLE",
            ),
          ] as IdentitySuggestionReason[]
        : ["YOUTUBE_EVIDENCE_PENDING" as const]),
    ],
  };
}

function mergeCandidate(
  existing: IdentitySuggestionCandidate | undefined,
  song: AppleItunesSong,
  score: ReturnType<typeof scoreIdentitySuggestion>,
  origins: IdentitySuggestionQueryOrigin[],
): IdentitySuggestionCandidate {
  const discoveredBy = [...new Set([...(existing?.discoveredBy ?? []), ...origins])];
  const releaseYear = Number(song.releaseDate.slice(0, 4));
  return identitySuggestionCandidateSchema.parse({
    apple: song,
    evidenceUrl: song.trackViewUrl,
    suggestedReleaseYear: releaseYear,
    releaseYearEvidence: {
      kind: "APPLE_CATALOG_RELEASE_DATE",
      releaseDate: song.releaseDate,
      warning: "CATALOG_DATE_REQUIRES_REVIEW",
    },
    ...score,
    discoveredBy,
    reviewRequired: true,
  });
}

export type BuildIdentitySuggestionsOptions = {
  inventory: PrivateLibraryInventory;
  inventorySha256: string;
  youtubeEvidence?: PrivateLibraryYouTubeEvidenceInput;
  youtubeEvidenceSha256?: string;
  cache?: AppleSearchCache;
  client: AppleItunesSearchClient;
  country?: string;
  queryLimit?: number;
  refresh?: boolean;
  onCacheChanged?: (cache: AppleSearchCache) => Promise<void>;
};

export async function buildPrivateLibraryIdentitySuggestions(
  options: BuildIdentitySuggestionsOptions,
): Promise<{ suggestions: PrivateLibraryIdentitySuggestions; cache: AppleSearchCache }> {
  const inventory = privateLibraryInventorySchema.parse(options.inventory);
  const inventorySha256 = sha256Schema.parse(options.inventorySha256);
  const youtubeEvidenceSha256 = options.youtubeEvidenceSha256 === undefined
    ? null
    : sha256Schema.parse(options.youtubeEvidenceSha256);
  if (Boolean(options.youtubeEvidence) !== Boolean(youtubeEvidenceSha256)) {
    throw new Error("YouTube evidence and its file hash must be provided together.");
  }
  if (options.youtubeEvidence && options.youtubeEvidence.inventorySha256 !== inventorySha256) {
    throw new Error("YouTube evidence was not generated from this exact inventory file.");
  }
  const country = (options.country ?? "US").toUpperCase();
  const queryLimit = options.queryLimit ?? APPLE_ITUNES_MAXIMUM_LIMIT;
  validateSearchOptions(country, queryLimit);
  const parsedCache = appleSearchCacheSchema.parse(options.cache ?? emptyAppleSearchCache());
  const cacheByKey = new Map(parsedCache.entries.map((entry) => [entry.key, entry] as const));
  const refreshedThisRun = new Set<string>();
  const youtubeById = options.youtubeEvidence
    ? new Map(options.youtubeEvidence.entries.map((entry) => [entry.youtubeVideoId, entry] as const))
    : null;
  const resultEntries: PrivateLibraryIdentitySuggestions["entries"] = [];

  for (const inventoryEntry of inventory.entries) {
    const evidence = youtubeById?.get(inventoryEntry.youtubeVideoId) ?? null;
    if (youtubeById && !evidence) {
      throw new Error(`YouTube evidence is missing inventory entry ${inventoryEntry.youtubeVideoId}.`);
    }
    if (evidence && evidence.source.sha256 !== inventoryEntry.source.sha256) {
      throw new Error(`YouTube evidence source hash changed for ${inventoryEntry.youtubeVideoId}.`);
    }
    const youtube = evidence?.youtube ?? null;
    if (youtube && youtube.videoId !== inventoryEntry.youtubeVideoId) {
      throw new Error(`YouTube evidence video ID changed for ${inventoryEntry.youtubeVideoId}.`);
    }

    const derivedQueries = deriveIdentitySearchQueries({
      relativePath: inventoryEntry.source.relativePath,
      videoId: inventoryEntry.youtubeVideoId,
      youtubeVideoTitle: youtube?.videoTitle,
    });
    const queryEvidence: Array<z.infer<typeof suggestionQuerySchema>> = [];
    const candidatesByTrackId = new Map<number, IdentitySuggestionCandidate>();
    const sourceFilenameTerm = filenameSearchTerm(
      inventoryEntry.source.relativePath,
      inventoryEntry.youtubeVideoId,
    );

    for (const query of derivedQueries) {
      const key = appleSearchCacheKey({ country, limit: queryLimit, term: query.term });
      let cached = cacheByKey.get(key);
      if (!cached || (options.refresh && !refreshedThisRun.has(key))) {
        const response = await options.client.search(query.term, { country, limit: queryLimit });
        cached = appleSearchCacheEntrySchema.parse({
          key,
          country,
          limit: queryLimit,
          term: query.term,
          fetchedAt: response.fetchedAt,
          songs: response.songs,
        });
        cacheByKey.set(key, cached);
        refreshedThisRun.add(key);
        if (options.onCacheChanged) {
          await options.onCacheChanged(appleSearchCacheSchema.parse({
            ...parsedCache,
            entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
          }));
        }
      }
      queryEvidence.push({
        term: query.term,
        origins: query.origins,
        cacheKey: key,
        fetchedAt: cached.fetchedAt,
      });
      for (const song of cached.songs) {
        const scored = scoreIdentitySuggestion(song, sourceFilenameTerm, youtube?.videoTitle);
        candidatesByTrackId.set(
          song.trackId,
          mergeCandidate(candidatesByTrackId.get(song.trackId), song, scored, query.origins),
        );
      }
    }

    const candidates = [...candidatesByTrackId.values()]
      .sort((left, right) => right.score - left.score || left.apple.trackId - right.apple.trackId)
      .slice(0, queryLimit);
    resultEntries.push({
      youtubeVideoId: inventoryEntry.youtubeVideoId,
      sourceSha256: inventoryEntry.source.sha256,
      youtubeApprovalFingerprint: youtube
        ? youtubeApprovalFingerprint({
            videoId: youtube.videoId,
            videoTitle: youtube.videoTitle,
            channelId: youtube.channelId,
          })
        : null,
      youtubeEvidenceStatus: youtube ? "BOUND" : "PENDING",
      status: candidates.length ? "SUGGESTIONS_READY" : "NO_MATCHES",
      queries: queryEvidence,
      candidates,
    });
  }

  const cache = appleSearchCacheSchema.parse({
    ...parsedCache,
    entries: [...cacheByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
  });
  const suggestions = privateLibraryIdentitySuggestionsSchema.parse({
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS",
    provider: "APPLE_ITUNES_SEARCH_API",
    inventorySha256,
    youtubeEvidenceSha256,
    country,
    queryLimit,
    entries: resultEntries,
    summary: {
      files: resultEntries.length,
      searched: resultEntries.length,
      pendingYouTubeEvidence: resultEntries.filter(
        (entry) => entry.youtubeEvidenceStatus === "PENDING",
      ).length,
      withSuggestions: resultEntries.filter((entry) => entry.status === "SUGGESTIONS_READY").length,
      highConfidenceCandidates: resultEntries.reduce(
        (sum, entry) => sum + entry.candidates.filter((candidate) => candidate.confidence === "HIGH").length,
        0,
      ),
    },
  });
  return { suggestions, cache };
}
