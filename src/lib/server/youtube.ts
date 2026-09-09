import "server-only";

import { z } from "zod";
import { productConfig } from "@/config/product";

const youtubeStatisticsResponse = z.object({
  items: z.array(z.object({
    id: z.string(),
    snippet: z.object({
      title: z.string(),
      channelTitle: z.string(),
    }).passthrough(),
    statistics: z.object({
      viewCount: z.string().regex(/^\d+$/u),
    }).passthrough(),
  }).passthrough()),
}).passthrough();

const youtubeErrorResponse = z.object({
  error: z.object({
    message: z.string().optional(),
    status: z.string().optional(),
    errors: z.array(z.object({
      reason: z.string().optional(),
    }).passthrough()).optional(),
  }).passthrough(),
}).passthrough();

export const youtubeVideoIdPattern = /^[A-Za-z0-9_-]{11}$/u;

export class YouTubeMetadataError extends Error {
  constructor(
    public readonly code: "NOT_CONFIGURED" | "INVALID_CREDENTIAL" | "UPSTREAM_ERROR" | "VIDEO_NOT_FOUND" | "INVALID_RESPONSE",
    message: string,
  ) {
    super(message);
  }
}

export type YouTubeVideoStatistics = {
  videoId: string;
  videoTitle: string;
  channelTitle: string;
  viewCount: bigint;
  fetchedAt: Date;
};

/**
 * Reads public statistics for one exact administrator-selected video. The
 * Data API does not establish that the uploader is an official artist channel.
 * The API key remains server-only and the response is allowlisted before use.
 */
export async function fetchYouTubeVideoStatistics(
  videoId: string,
  options: { apiKey?: string; fetcher?: typeof fetch; now?: Date } = {},
): Promise<YouTubeVideoStatistics> {
  if (!youtubeVideoIdPattern.test(videoId)) {
    throw new YouTubeMetadataError("VIDEO_NOT_FOUND", "The selected YouTube video ID is invalid.");
  }
  const apiKey = options.apiKey ?? process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) {
    throw new YouTubeMetadataError(
      "NOT_CONFIGURED",
      "YouTube statistics are not configured. Add YOUTUBE_API_KEY to the server environment.",
    );
  }

  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,statistics");
  url.searchParams.set("id", videoId);
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(url, {
      cache: "no-store",
      headers: {
        accept: "application/json",
        "X-Goog-Api-Key": apiKey,
      },
      signal: AbortSignal.timeout(productConfig.publication.popularity.refreshTimeoutMs),
    });
  } catch {
    throw new YouTubeMetadataError(
      "UPSTREAM_ERROR",
      "YouTube could not refresh this video's public statistics.",
    );
  }
  if (!response.ok) {
    const parsedError = youtubeErrorResponse.safeParse(
      await response.json().catch(() => undefined),
    );
    const upstreamMessage = parsedError.success
      ? parsedError.data.error.message ?? ""
      : "";
    const upstreamStatus = parsedError.success
      ? parsedError.data.error.status ?? ""
      : "";
    const upstreamReasons = parsedError.success
      ? (parsedError.data.error.errors ?? []).flatMap((error) => error.reason ?? [])
      : [];
    if (
      response.status === 400
      && (
        /api key not valid/iu.test(upstreamMessage)
        || upstreamStatus === "INVALID_ARGUMENT"
        || upstreamReasons.includes("keyInvalid")
      )
    ) {
      throw new YouTubeMetadataError(
        "INVALID_CREDENTIAL",
        "YOUTUBE_API_KEY is not a valid Google API key. Create a standard API key (it normally begins with AIza), enable YouTube Data API v3 for that project, and do not paste an OAuth client ID.",
      );
    }
    throw new YouTubeMetadataError(
      "UPSTREAM_ERROR",
      "YouTube could not refresh this video's public statistics.",
    );
  }

  const parsed = youtubeStatisticsResponse.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw new YouTubeMetadataError("INVALID_RESPONSE", "YouTube returned an invalid statistics response.");
  }
  const item = parsed.data.items.find((candidate) => candidate.id === videoId);
  if (!item) {
    throw new YouTubeMetadataError("VIDEO_NOT_FOUND", "The selected YouTube video is unavailable or not public.");
  }

  return {
    videoId,
    videoTitle: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    viewCount: BigInt(item.statistics.viewCount),
    fetchedAt: options.now ?? new Date(),
  };
}
