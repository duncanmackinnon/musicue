import "server-only";

import { z } from "zod";

const YOUTUBE_VIDEOS_ENDPOINT = "https://www.googleapis.com/youtube/v3/videos";
const YOUTUBE_PLAYLIST_ITEMS_ENDPOINT = "https://www.googleapis.com/youtube/v3/playlistItems";
const MUSIC_VIDEO_CATEGORY_ID = "10";
const MAX_VIDEOS_PER_REQUEST = 50;
const MAX_PLAYLIST_ITEMS_PER_REQUEST = 50;
const DEFAULT_TIMEOUT_MS = 10_000;

const requestedVideoFields = [
  "id",
  "snippet(publishedAt,channelId,title,channelTitle,categoryId,liveBroadcastContent)",
  "contentDetails(duration,licensedContent,regionRestriction(allowed,blocked))",
  "statistics(viewCount)",
  "status(privacyStatus,embeddable,publicStatsViewable)",
].join(",");

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const youtubePlaylistIdSchema = z.string().regex(/^[A-Za-z0-9_-]{10,64}$/u);
const youtubeRegionCodeSchema = z.string().regex(/^[A-Z]{2}$/u);
const youtubeDecimalSchema = z.string().regex(/^\d+$/u);
const youtubePublishedAtSchema = z.string().refine(
  (value) => /^\d{4}-\d{2}-\d{2}T/u.test(value) && !Number.isNaN(Date.parse(value)),
  "Expected a YouTube publication timestamp",
);

const youtubeRegionRestrictionSchema = z.object({
  allowed: z.array(youtubeRegionCodeSchema).optional(),
  blocked: z.array(youtubeRegionCodeSchema).optional(),
}).strict();

const youtubeVideoResourceSchema = z.object({
  id: youtubeVideoIdSchema,
  snippet: z.object({
    publishedAt: youtubePublishedAtSchema,
    channelId: z.string().min(1),
    title: z.string(),
    channelTitle: z.string(),
    categoryId: z.string().regex(/^\d+$/u),
    liveBroadcastContent: z.enum(["none", "live", "upcoming"]),
  }).strict(),
  contentDetails: z.object({
    duration: z.string().min(2).startsWith("P"),
    licensedContent: z.boolean(),
    regionRestriction: youtubeRegionRestrictionSchema.optional(),
  }).strict(),
  statistics: z.object({
    viewCount: youtubeDecimalSchema,
  }).strict(),
  status: z.object({
    privacyStatus: z.enum(["private", "public", "unlisted"]),
    embeddable: z.boolean(),
    publicStatsViewable: z.boolean(),
  }).strict(),
}).strict();

const youtubeVideosResponseSchema = z.object({
  items: z.array(youtubeVideoResourceSchema).max(MAX_VIDEOS_PER_REQUEST),
}).strict();

const youtubePlaylistItemsResponseSchema = z.object({
  nextPageToken: z.string().min(1).optional(),
  items: z.array(z.object({
    contentDetails: z.object({
      videoId: youtubeVideoIdSchema,
    }).strict(),
    snippet: z.object({
      position: z.number().int().nonnegative(),
    }).strict(),
  }).strict()).max(MAX_PLAYLIST_ITEMS_PER_REQUEST),
}).strict();

type YouTubeVideoResource = z.infer<typeof youtubeVideoResourceSchema>;

export type YouTubeCorpusApiErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_ARGUMENT"
  | "AUTHENTICATION_FAILED"
  | "ACCESS_DENIED"
  | "RATE_LIMITED"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_ERROR"
  | "INVALID_RESPONSE";

export type YouTubeCorpusOperation = "DISCOVER" | "HYDRATE";

export class YouTubeCorpusApiError extends Error {
  readonly name = "YouTubeCorpusApiError";

  constructor(
    public readonly code: YouTubeCorpusApiErrorCode,
    message: string,
    public readonly operation: YouTubeCorpusOperation,
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super(message);
  }
}

export type YouTubeCorpusVideo = {
  videoId: string;
  /** Raw YouTube video metadata. This is not a parsed song title or artist. */
  snippet: {
    publishedAt: string;
    channelId: string;
    title: string;
    channelTitle: string;
    categoryId: string;
    liveBroadcastContent: "none" | "live" | "upcoming";
  };
  contentDetails: {
    duration: string;
    /** Partner-claimed content is not, by itself, proof that a video is official. */
    licensedContent: boolean;
    regionRestriction: {
      allowed: string[] | null;
      blocked: string[] | null;
    } | null;
  };
  statistics: {
    /** Decimal string so counts above Number.MAX_SAFE_INTEGER remain JSON-safe. */
    viewCount: string;
  };
  status: {
    privacyStatus: "private" | "public" | "unlisted";
    embeddable: boolean;
    publicStatsViewable: boolean;
  };
  fetchedAt: string;
};

export type YouTubePopularMusicDiscovery = {
  regionCode: string;
  videos: YouTubeCorpusVideo[];
};

export type YouTubeCorpusPlaylistEntry = {
  videoId: string;
  /** YouTube returns a zero-based position; corpus ranks are one-based. */
  position: number;
};

export type YouTubeCorpusPlaylist = {
  playlistId: string;
  entries: YouTubeCorpusPlaylistEntry[];
};

export type YouTubeVideoHydration = {
  videos: YouTubeCorpusVideo[];
  unavailableVideoIds: string[];
};

export type YouTubeCorpusApiClientOptions = {
  apiKey?: string;
  fetcher?: typeof fetch;
  clock?: () => Date;
  timeoutMs?: number;
};

function invalidArgument(
  operation: YouTubeCorpusOperation,
  message: string,
): YouTubeCorpusApiError {
  return new YouTubeCorpusApiError("INVALID_ARGUMENT", message, operation, false);
}

function upstreamHttpError(
  operation: YouTubeCorpusOperation,
  status: number,
): YouTubeCorpusApiError {
  if (status === 400 || status === 401) {
    return new YouTubeCorpusApiError(
      "AUTHENTICATION_FAILED",
      "YouTube rejected the API credentials or request.",
      operation,
      false,
      status,
    );
  }
  if (status === 403) {
    return new YouTubeCorpusApiError(
      "ACCESS_DENIED",
      "YouTube denied the request. Check the API key restrictions and available quota.",
      operation,
      false,
      status,
    );
  }
  if (status === 429) {
    return new YouTubeCorpusApiError(
      "RATE_LIMITED",
      "YouTube rate-limited the corpus request. Retry it later.",
      operation,
      true,
      status,
    );
  }
  if (status >= 500) {
    return new YouTubeCorpusApiError(
      "UPSTREAM_UNAVAILABLE",
      "YouTube is temporarily unavailable. Retry the corpus request later.",
      operation,
      true,
      status,
    );
  }
  return new YouTubeCorpusApiError(
    "UPSTREAM_ERROR",
    `YouTube returned an unexpected HTTP ${status} response.`,
    operation,
    false,
    status,
  );
}

function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function serializeVideo(
  resource: YouTubeVideoResource,
  fetchedAt: string,
): YouTubeCorpusVideo {
  const restriction = resource.contentDetails.regionRestriction;
  return {
    videoId: resource.id,
    snippet: {
      publishedAt: resource.snippet.publishedAt,
      channelId: resource.snippet.channelId,
      title: resource.snippet.title,
      channelTitle: resource.snippet.channelTitle,
      categoryId: resource.snippet.categoryId,
      liveBroadcastContent: resource.snippet.liveBroadcastContent,
    },
    contentDetails: {
      duration: resource.contentDetails.duration,
      licensedContent: resource.contentDetails.licensedContent,
      regionRestriction: restriction
        ? {
            allowed: restriction.allowed ?? null,
            blocked: restriction.blocked ?? null,
          }
        : null,
    },
    statistics: {
      viewCount: BigInt(resource.statistics.viewCount).toString(),
    },
    status: {
      privacyStatus: resource.status.privacyStatus,
      embeddable: resource.status.embeddable,
      publicStatsViewable: resource.status.publicStatsViewable,
    },
    fetchedAt,
  };
}

/**
 * Minimal server-only client for discovering YouTube music-video candidates.
 * It returns raw, allowlisted YouTube metadata and deliberately makes no claim
 * that a channel/video is official or that a title identifies a song/artist.
 */
export class YouTubeCorpusApiClient {
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly clock: () => Date;
  private readonly timeoutMs: number;

  constructor(options: YouTubeCorpusApiClientOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.YOUTUBE_API_KEY ?? "").trim();
    this.fetcher = options.fetcher ?? fetch;
    this.clock = options.clock ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0) {
      throw invalidArgument("DISCOVER", "The YouTube request timeout must be a positive integer.");
    }
  }

  async discoverMostPopularMusicVideos(
    regionCode: string,
  ): Promise<YouTubePopularMusicDiscovery> {
    const parsedRegion = youtubeRegionCodeSchema.safeParse(regionCode);
    if (!parsedRegion.success) {
      throw invalidArgument("DISCOVER", "YouTube regionCode must be a two-letter uppercase code.");
    }

    const url = this.baseUrl("DISCOVER");
    url.searchParams.set("chart", "mostPopular");
    url.searchParams.set("videoCategoryId", MUSIC_VIDEO_CATEGORY_ID);
    url.searchParams.set("regionCode", parsedRegion.data);
    url.searchParams.set("maxResults", String(MAX_VIDEOS_PER_REQUEST));

    const resources = await this.requestVideos(url, "DISCOVER");
    const fetchedAt = this.currentTimestamp("DISCOVER");
    return {
      regionCode: parsedRegion.data,
      videos: resources.map((resource) => serializeVideo(resource, fetchedAt)),
    };
  }

  async listPlaylistVideos(playlistId: string): Promise<YouTubeCorpusPlaylist> {
    const parsedPlaylistId = youtubePlaylistIdSchema.safeParse(playlistId);
    if (!parsedPlaylistId.success) {
      throw invalidArgument("DISCOVER", "YouTube playlist ID is invalid.");
    }

    const entries = new Map<string, YouTubeCorpusPlaylistEntry>();
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const url = this.baseUrl("DISCOVER", YOUTUBE_PLAYLIST_ITEMS_ENDPOINT);
      url.searchParams.set("part", "contentDetails,snippet");
      url.searchParams.set("playlistId", parsedPlaylistId.data);
      url.searchParams.set("maxResults", String(MAX_PLAYLIST_ITEMS_PER_REQUEST));
      url.searchParams.set(
        "fields",
        "nextPageToken,items(contentDetails(videoId),snippet(position))",
      );
      if (pageToken) url.searchParams.set("pageToken", pageToken);

      const rawResponse = await this.requestJson(url, "DISCOVER");
      const parsedPage = youtubePlaylistItemsResponseSchema.safeParse(rawResponse);
      if (!parsedPage.success) {
        throw new YouTubeCorpusApiError(
          "INVALID_RESPONSE",
          "YouTube returned a playlist response outside the corpus metadata allowlist.",
          "DISCOVER",
          false,
        );
      }
      for (const item of parsedPage.data.items) {
        const entry = {
          videoId: item.contentDetails.videoId,
          position: item.snippet.position + 1,
        };
        const existing = entries.get(entry.videoId);
        if (!existing || entry.position < existing.position) {
          entries.set(entry.videoId, entry);
        }
      }

      pageToken = parsedPage.data.nextPageToken;
      if (pageToken) {
        if (seenPageTokens.has(pageToken)) {
          throw new YouTubeCorpusApiError(
            "INVALID_RESPONSE",
            "YouTube repeated a playlist page token.",
            "DISCOVER",
            false,
          );
        }
        seenPageTokens.add(pageToken);
      }
    } while (pageToken);

    return {
      playlistId: parsedPlaylistId.data,
      entries: [...entries.values()].sort((left, right) =>
        left.position - right.position || left.videoId.localeCompare(right.videoId)),
    };
  }

  async hydrateVideos(videoIds: readonly string[]): Promise<YouTubeVideoHydration> {
    const uniqueVideoIds = [...new Set(videoIds)];
    const invalidVideoId = uniqueVideoIds.find(
      (videoId) => !youtubeVideoIdSchema.safeParse(videoId).success,
    );
    if (invalidVideoId !== undefined) {
      throw invalidArgument("HYDRATE", "Every YouTube video ID must contain exactly 11 valid characters.");
    }
    if (uniqueVideoIds.length === 0) {
      return { videos: [], unavailableVideoIds: [] };
    }

    const hydrated = new Map<string, YouTubeCorpusVideo>();
    for (const videoIdChunk of chunksOf(uniqueVideoIds, MAX_VIDEOS_PER_REQUEST)) {
      const url = this.baseUrl("HYDRATE");
      url.searchParams.set("id", videoIdChunk.join(","));
      const resources = await this.requestVideos(url, "HYDRATE");
      const requestedIds = new Set(videoIdChunk);
      const seenIds = new Set<string>();
      for (const resource of resources) {
        if (!requestedIds.has(resource.id) || seenIds.has(resource.id)) {
          throw new YouTubeCorpusApiError(
            "INVALID_RESPONSE",
            "YouTube returned an unexpected video in a hydration response.",
            "HYDRATE",
            false,
          );
        }
        seenIds.add(resource.id);
      }

      const fetchedAt = this.currentTimestamp("HYDRATE");
      for (const resource of resources) {
        hydrated.set(resource.id, serializeVideo(resource, fetchedAt));
      }
    }

    return {
      videos: uniqueVideoIds.flatMap((videoId) => {
        const video = hydrated.get(videoId);
        return video ? [video] : [];
      }),
      unavailableVideoIds: uniqueVideoIds.filter((videoId) => !hydrated.has(videoId)),
    };
  }

  private baseUrl(
    operation: YouTubeCorpusOperation,
    endpoint = YOUTUBE_VIDEOS_ENDPOINT,
  ): URL {
    if (!this.apiKey) {
      throw new YouTubeCorpusApiError(
        "NOT_CONFIGURED",
        "YouTube corpus discovery is not configured. Add YOUTUBE_API_KEY to the server environment.",
        operation,
        false,
      );
    }

    return new URL(endpoint);
  }

  private currentTimestamp(operation: YouTubeCorpusOperation): string {
    const now = this.clock();
    if (!(now instanceof Date) || Number.isNaN(now.valueOf())) {
      throw invalidArgument(operation, "The YouTube corpus clock must return a valid Date.");
    }
    return now.toISOString();
  }

  private async requestVideos(
    url: URL,
    operation: YouTubeCorpusOperation,
  ): Promise<YouTubeVideoResource[]> {
    url.searchParams.set("part", "snippet,contentDetails,statistics,status");
    url.searchParams.set("fields", `items(${requestedVideoFields})`);
    const rawResponse = await this.requestJson(url, operation);
    const parsed = youtubeVideosResponseSchema.safeParse(rawResponse);
    if (!parsed.success) {
      throw new YouTubeCorpusApiError(
        "INVALID_RESPONSE",
        "YouTube returned a response outside the corpus metadata allowlist.",
        operation,
        false,
      );
    }
    return parsed.data.items;
  }

  private async requestJson(
    url: URL,
    operation: YouTubeCorpusOperation,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        cache: "no-store",
        headers: {
          accept: "application/json",
          "X-Goog-Api-Key": this.apiKey,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new YouTubeCorpusApiError(
        "UPSTREAM_UNAVAILABLE",
        "YouTube could not be reached. Retry the corpus request later.",
        operation,
        true,
      );
    }

    if (!response.ok) {
      throw upstreamHttpError(operation, response.status);
    }

    return response.json().catch(() => undefined);
  }
}

export function createYouTubeCorpusApiClient(
  options: YouTubeCorpusApiClientOptions = {},
): YouTubeCorpusApiClient {
  return new YouTubeCorpusApiClient(options);
}
