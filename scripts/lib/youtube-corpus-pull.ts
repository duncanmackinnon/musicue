import type {
  DiscoveredYouTubeCorpusCandidate,
  DiscoveredYouTubeCorpusSnapshot,
} from "../../src/lib/catalog/youtube-corpus";
import {
  discoveredYouTubeCorpusSnapshotSchema,
  type YouTubeCorpusSourceRef,
} from "../../src/lib/catalog/youtube-corpus";
import type {
  YouTubeCorpusApiClient,
  YouTubeCorpusVideo,
} from "../../src/lib/server/youtube-corpus-api";
import { createYouTubeCorpusApiClient } from "../../src/lib/server/youtube-corpus-api";

export const DEFAULT_YOUTUBE_CHART_PLAYLISTS = [
  { market: "GLOBAL", playlistId: "PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM" },
  { market: "US", playlistId: "PL4fGSI1pDJn69On1f-8NAvX_CYlx7QyZc" },
  { market: "CA", playlistId: "PL4fGSI1pDJn4IeWA7bBJYh__qgOCRMkIh" },
  { market: "GB", playlistId: "PL4fGSI1pDJn688ebB8czINn0_nov50e3A" },
  { market: "AU", playlistId: "PL4fGSI1pDJn44PMHPLYatj8rta8WYtZ8_" },
] as const;

export type YouTubeCorpusPlaylistSource = {
  market?: string;
  playlistId: string;
};

type DiscoveredVideo = {
  videoId: string;
  sourceRefs: YouTubeCorpusSourceRef[];
};

export type YouTubeCorpusPullProgress = {
  snapshot: DiscoveredYouTubeCorpusSnapshot;
  completed: number;
  total: number;
};

export type YouTubeCorpusPullResult = {
  snapshot: DiscoveredYouTubeCorpusSnapshot;
  unavailableVideoIds: string[];
  reusedCandidateCount: number;
};

type PullDependencies = {
  apiClient?: Pick<
    YouTubeCorpusApiClient,
    "discoverMostPopularMusicVideos" | "hydrateVideos" | "listPlaylistVideos"
  >;
  clock?: () => Date;
};

export type PullYouTubeCorpusOptions = {
  playlistSources: readonly YouTubeCorpusPlaylistSource[];
  regionCodes?: readonly string[];
  apiKey?: string;
  limit?: number;
  maxReuseAgeMs?: number;
  previousSnapshot?: DiscoveredYouTubeCorpusSnapshot | null;
  onProgress?: (progress: YouTubeCorpusPullProgress) => Promise<void> | void;
  dependencies?: PullDependencies;
};

function sourceRefKey(source: YouTubeCorpusSourceRef): string {
  return source.discoveryMethod === "YOUTUBE_DATA_API_REGIONAL_CHART"
    ? `${source.discoveryMethod}:${source.regionCode}:${source.rank}`
    : `${source.discoveryMethod}:${source.playlistId}:${source.rank}`;
}

function sortSourceRefs(sourceRefs: readonly YouTubeCorpusSourceRef[]): YouTubeCorpusSourceRef[] {
  return [...new Map(sourceRefs.map((source) => [sourceRefKey(source), source])).values()]
    .sort((left, right) => {
      const leftKey = sourceRefKey(left);
      const rightKey = sourceRefKey(right);
      return leftKey.localeCompare(rightKey);
    });
}

function addDiscoveredVideo(
  videos: Map<string, DiscoveredVideo>,
  videoId: string,
  sourceRef: YouTubeCorpusSourceRef,
): void {
  const existing = videos.get(videoId);
  if (existing) existing.sourceRefs = sortSourceRefs([...existing.sourceRefs, sourceRef]);
  else videos.set(videoId, { videoId, sourceRefs: [sourceRef] });
}

export function parseIso8601DurationSeconds(value: string): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.\d+)?S)?)?$/u.exec(value);
  if (!match) throw new Error(`Unsupported YouTube duration: ${value}`);
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  const total = days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new Error(`Unsupported YouTube duration: ${value}`);
  }
  return total;
}

function candidateFromApiVideo(
  video: YouTubeCorpusVideo,
  sourceRefs: readonly YouTubeCorpusSourceRef[],
): DiscoveredYouTubeCorpusCandidate {
  return {
    videoId: video.videoId,
    videoTitle: video.snippet.title,
    channelId: video.snippet.channelId,
    channelTitle: video.snippet.channelTitle,
    viewCount: video.statistics.viewCount,
    durationSeconds: parseIso8601DurationSeconds(video.contentDetails.duration),
    fetchedAt: video.fetchedAt,
    hydrationMethod: "YOUTUBE_DATA_API_V3",
    sourceRefs: sortSourceRefs(sourceRefs),
    publishedAt: video.snippet.publishedAt,
    categoryId: video.snippet.categoryId,
    privacyStatus: video.status.privacyStatus,
    embeddable: video.status.embeddable,
  };
}

function snapshotAt(
  now: Date,
  options: Pick<PullYouTubeCorpusOptions, "playlistSources" | "regionCodes">,
  candidates: readonly DiscoveredYouTubeCorpusCandidate[],
): DiscoveredYouTubeCorpusSnapshot {
  return discoveredYouTubeCorpusSnapshotSchema.parse({
    schemaVersion: 1,
    provider: "YOUTUBE",
    generatedAt: now.toISOString(),
    sources: [
      ...options.playlistSources.map((source) => ({
        discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST" as const,
        playlistId: source.playlistId,
      })),
      ...(options.regionCodes ?? []).map((regionCode) => ({
        discoveryMethod: "YOUTUBE_DATA_API_REGIONAL_CHART" as const,
        regionCode,
        videoCategoryId: "10" as const,
      })),
    ],
    candidates: [...candidates].sort((left, right) => left.videoId.localeCompare(right.videoId)),
  });
}

function reusableCandidate(
  previous: DiscoveredYouTubeCorpusSnapshot | null | undefined,
  videoId: string,
  now: Date,
  maxReuseAgeMs: number,
): DiscoveredYouTubeCorpusCandidate | null {
  const candidate = previous?.candidates.find((item) => item.videoId === videoId);
  if (!candidate || candidate.hydrationMethod !== "YOUTUBE_DATA_API_V3") return null;
  const age = now.valueOf() - Date.parse(candidate.fetchedAt);
  return age >= 0 && age <= maxReuseAgeMs ? candidate : null;
}

/** Pulls raw YouTube evidence only. It never parses a video title into a song. */
export async function pullYouTubeCorpus(
  options: PullYouTubeCorpusOptions,
): Promise<YouTubeCorpusPullResult> {
  if (options.playlistSources.length === 0 && (options.regionCodes?.length ?? 0) === 0) {
    throw new Error("At least one YouTube discovery source is required.");
  }
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  if (!(limit === Number.POSITIVE_INFINITY || (Number.isSafeInteger(limit) && limit > 0))) {
    throw new Error("YouTube corpus limit must be a positive integer.");
  }
  const maxReuseAgeMs = options.maxReuseAgeMs ?? 24 * 60 * 60 * 1_000;
  const clock = options.dependencies?.clock ?? (() => new Date());
  const now = clock();
  if (Number.isNaN(now.valueOf())) throw new Error("YouTube corpus clock returned an invalid date.");
  const apiClient = options.dependencies?.apiClient
    ?? createYouTubeCorpusApiClient({ apiKey: options.apiKey, clock });

  const discovered = new Map<string, DiscoveredVideo>();
  const playlistResults = await Promise.all(options.playlistSources.map(async (source) => ({
    source,
    entries: (await apiClient.listPlaylistVideos(source.playlistId)).entries,
  })));
  for (const { source, entries } of playlistResults) {
    for (const entry of entries) {
      addDiscoveredVideo(discovered, entry.videoId, {
        discoveryMethod: "YOUTUBE_PUBLIC_PLAYLIST",
        playlistId: source.playlistId,
        rank: entry.position,
      });
    }
  }

  const apiVideos = new Map<string, YouTubeCorpusVideo>();
  for (const regionCode of options.regionCodes ?? []) {
    const chart = await apiClient.discoverMostPopularMusicVideos(regionCode);
    chart.videos.forEach((video, index) => {
      apiVideos.set(video.videoId, video);
      addDiscoveredVideo(discovered, video.videoId, {
        discoveryMethod: "YOUTUBE_DATA_API_REGIONAL_CHART",
        regionCode,
        videoCategoryId: "10",
        rank: index + 1,
      });
    });
  }

  const ordered = [...discovered.values()]
    .sort((left, right) => {
      const leftRank = Math.min(...left.sourceRefs.map((source) => source.rank));
      const rightRank = Math.min(...right.sourceRefs.map((source) => source.rank));
      return leftRank - rightRank || right.sourceRefs.length - left.sourceRefs.length
        || left.videoId.localeCompare(right.videoId);
    })
    .slice(0, limit);
  const selectedIds = ordered.map((item) => item.videoId);

  const candidates = new Map<string, DiscoveredYouTubeCorpusCandidate>();
  let reusedCandidateCount = 0;
  for (const item of ordered) {
    const prior = reusableCandidate(
      options.previousSnapshot,
      item.videoId,
      now,
      maxReuseAgeMs,
    );
    if (prior) {
      candidates.set(item.videoId, { ...prior, sourceRefs: sortSourceRefs(item.sourceRefs) });
      reusedCandidateCount += 1;
    }
  }

  const unavailableVideoIds: string[] = [];
  const pending = ordered.filter((item) => !candidates.has(item.videoId));
  let completed = candidates.size;
  const reportProgress = async (): Promise<void> => {
    if (!options.onProgress) return;
    await options.onProgress({
      snapshot: snapshotAt(now, options, [...candidates.values()]),
      completed,
      total: selectedIds.length,
    });
  };

  if (pending.length > 0) {
    const hydration = await apiClient.hydrateVideos(pending.map((item) => item.videoId));
    for (const video of hydration.videos) apiVideos.set(video.videoId, video);
    unavailableVideoIds.push(...hydration.unavailableVideoIds);
    for (const item of pending) {
      const video = apiVideos.get(item.videoId);
      if (video) {
        candidates.set(item.videoId, candidateFromApiVideo(video, item.sourceRefs));
      }
      completed += 1;
      await reportProgress();
    }
  }

  return {
    snapshot: snapshotAt(now, options, [...candidates.values()]),
    unavailableVideoIds: unavailableVideoIds.sort(),
    reusedCandidateCount,
  };
}
