import "server-only";

import { z } from "zod";

import {
  privateLibraryInventorySchema,
  privateLibraryInventorySourceSchema,
  type PrivateLibraryInventory,
} from "@/lib/catalog/private-library-inventory";
import {
  createYouTubeCorpusApiClient,
  YouTubeCorpusApiError,
  type YouTubeCorpusApiClientOptions,
  type YouTubeCorpusVideo,
} from "@/lib/server/youtube-corpus-api";

export const standardGoogleApiKeyPattern = /^AIza[A-Za-z0-9_-]{35}$/u;

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const decimalCountSchema = z.string().regex(/^(?:0|[1-9]\d*)$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);

const youtubePublicAvailabilitySchema = z.object({
  privacyStatus: z.enum(["private", "public", "unlisted"]),
  embeddable: z.boolean(),
  publicStatsViewable: z.boolean(),
}).strict();

export const privateLibraryYouTubeMetadataSchema = z.object({
  videoId: youtubeVideoIdSchema,
  /** The uploader-supplied title is raw evidence, not a canonical song title. */
  videoTitle: z.string().max(1_000),
  channelTitle: z.string().min(1).max(500),
  channelId: z.string().min(1).max(200),
  viewCount: decimalCountSchema,
  publishedAt: z.string().datetime({ offset: true }),
  /** The exact ISO 8601 duration returned by YouTube. */
  duration: z.string().min(2).startsWith("P"),
  fetchedAt: z.string().datetime({ offset: true }),
  publicAvailability: youtubePublicAvailabilitySchema,
}).strict();

const privateLibraryYouTubeEvidenceEntrySchema = z.object({
  youtubeVideoId: youtubeVideoIdSchema,
  source: privateLibraryInventorySourceSchema,
  youtube: privateLibraryYouTubeMetadataSchema.nullable(),
}).strict().superRefine((entry, context) => {
  if (entry.youtube && entry.youtube.videoId !== entry.youtubeVideoId) {
    context.addIssue({
      code: "custom",
      path: ["youtube", "videoId"],
      message: "YouTube evidence must match the inventory video ID.",
    });
  }
});

export const privateLibraryYouTubeEvidenceSchema = z.object({
  schemaVersion: z.literal(1),
  evidenceType: z.literal("PRIVATE_LIBRARY_YOUTUBE_METADATA"),
  provider: z.literal("YOUTUBE_DATA_API_V3"),
  generatedAt: z.string().datetime({ offset: true }),
  /** SHA-256 over the exact UTF-8 bytes of inventory.v1.json. */
  inventorySha256: sha256Schema,
  sourceRoot: z.string().min(1).max(1_024),
  entries: z.array(privateLibraryYouTubeEvidenceEntrySchema).min(1),
  missingVideoIds: z.array(youtubeVideoIdSchema),
}).strict().superRefine((snapshot, context) => {
  const actualMissing = snapshot.entries
    .filter((entry) => entry.youtube === null)
    .map((entry) => entry.youtubeVideoId);
  if (actualMissing.length !== snapshot.missingVideoIds.length
      || actualMissing.some((videoId, index) => snapshot.missingVideoIds[index] !== videoId)) {
    context.addIssue({
      code: "custom",
      path: ["missingVideoIds"],
      message: "Missing video IDs must exactly match entries without YouTube evidence.",
    });
  }
});

export type PrivateLibraryYouTubeMetadata = z.infer<
  typeof privateLibraryYouTubeMetadataSchema
>;

export type PrivateLibraryYouTubeEvidence = z.infer<
  typeof privateLibraryYouTubeEvidenceSchema
>;

export type PrivateLibraryYouTubeEvidenceErrorCode =
  | "MISSING_API_KEY"
  | "INVALID_API_KEY_FORMAT"
  | "AUTHENTICATION_FAILED"
  | "ACCESS_DENIED"
  | "INVALID_RESPONSE";

export class PrivateLibraryYouTubeEvidenceError extends Error {
  readonly name = "PrivateLibraryYouTubeEvidenceError";

  constructor(
    public readonly code: PrivateLibraryYouTubeEvidenceErrorCode,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
  }
}

const apiKeyInstructions =
  "Create a standard Google Cloud API key under APIs & Services > Credentials, "
  + "enable YouTube Data API v3, and put that key in YOUTUBE_API_KEY. "
  + "A standard key begins with AIza; do not paste an OAuth client ID or client secret.";

export function validatePrivateLibraryYouTubeApiKey(apiKey: string | undefined): string {
  const trimmed = apiKey?.trim() ?? "";
  if (!trimmed) {
    throw new PrivateLibraryYouTubeEvidenceError(
      "MISSING_API_KEY",
      `YOUTUBE_API_KEY is missing. ${apiKeyInstructions}`,
    );
  }
  if (!standardGoogleApiKeyPattern.test(trimmed)) {
    throw new PrivateLibraryYouTubeEvidenceError(
      "INVALID_API_KEY_FORMAT",
      `YOUTUBE_API_KEY is not a standard Google API key. ${apiKeyInstructions}`,
    );
  }
  return trimmed;
}

function rawMetadata(video: YouTubeCorpusVideo): PrivateLibraryYouTubeMetadata {
  return {
    videoId: video.videoId,
    videoTitle: video.snippet.title,
    channelTitle: video.snippet.channelTitle,
    channelId: video.snippet.channelId,
    viewCount: video.statistics.viewCount,
    publishedAt: video.snippet.publishedAt,
    duration: video.contentDetails.duration,
    fetchedAt: video.fetchedAt,
    publicAvailability: {
      privacyStatus: video.status.privacyStatus,
      embeddable: video.status.embeddable,
      publicStatsViewable: video.status.publicStatsViewable,
    },
  };
}

function actionableApiError(error: YouTubeCorpusApiError): never {
  if (error.code === "AUTHENTICATION_FAILED") {
    throw new PrivateLibraryYouTubeEvidenceError(
      "AUTHENTICATION_FAILED",
      `YouTube rejected YOUTUBE_API_KEY. ${apiKeyInstructions}`,
      error,
    );
  }
  if (error.code === "ACCESS_DENIED") {
    throw new PrivateLibraryYouTubeEvidenceError(
      "ACCESS_DENIED",
      "YouTube denied the metadata request. Confirm YouTube Data API v3 is enabled for "
        + "the key's Google Cloud project and that its API restrictions allow that API.",
      error,
    );
  }
  if (error.code === "INVALID_RESPONSE") {
    throw new PrivateLibraryYouTubeEvidenceError(
      "INVALID_RESPONSE",
      "YouTube returned metadata outside the strict evidence allowlist; no evidence was saved.",
      error,
    );
  }
  throw error;
}

export type HydratePrivateLibraryYouTubeEvidenceOptions = Pick<
  YouTubeCorpusApiClientOptions,
  "apiKey" | "fetcher" | "clock" | "timeoutMs"
> & {
  /** SHA-256 over the exact serialized inventory file bytes. */
  inventorySha256: string;
};

/**
 * Hydrates exact inventory video IDs. It deliberately does not infer a song,
 * artist, release year, or whether a video/channel is official.
 */
export async function hydratePrivateLibraryYouTubeEvidence(
  inventoryInput: PrivateLibraryInventory,
  options: HydratePrivateLibraryYouTubeEvidenceOptions,
): Promise<PrivateLibraryYouTubeEvidence> {
  const inventory = privateLibraryInventorySchema.parse(inventoryInput);
  const inventorySha256 = sha256Schema.parse(options.inventorySha256);
  const apiKey = validatePrivateLibraryYouTubeApiKey(
    options.apiKey ?? process.env.YOUTUBE_API_KEY,
  );
  const clock = options.clock ?? (() => new Date());
  const generatedAtDate = clock();
  if (!(generatedAtDate instanceof Date) || Number.isNaN(generatedAtDate.valueOf())) {
    throw new Error("The YouTube evidence clock must return a valid Date.");
  }
  const generatedAt = generatedAtDate.toISOString();
  const client = createYouTubeCorpusApiClient({
    apiKey,
    fetcher: options.fetcher,
    clock: () => generatedAtDate,
    timeoutMs: options.timeoutMs,
  });

  let hydration;
  try {
    hydration = await client.hydrateVideos(
      inventory.entries.map((entry) => entry.youtubeVideoId),
    );
  } catch (error) {
    if (error instanceof YouTubeCorpusApiError) actionableApiError(error);
    throw error;
  }

  const videos = new Map(
    hydration.videos.map((video) => [video.videoId, rawMetadata(video)] as const),
  );
  const snapshot = {
    schemaVersion: 1 as const,
    evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA" as const,
    provider: "YOUTUBE_DATA_API_V3" as const,
    generatedAt,
    inventorySha256,
    sourceRoot: inventory.sourceRoot,
    entries: inventory.entries.map((entry) => ({
      youtubeVideoId: entry.youtubeVideoId,
      source: entry.source,
      youtube: videos.get(entry.youtubeVideoId) ?? null,
    })),
    missingVideoIds: inventory.entries
      .filter((entry) => !videos.has(entry.youtubeVideoId))
      .map((entry) => entry.youtubeVideoId),
  };
  return privateLibraryYouTubeEvidenceSchema.parse(snapshot);
}
