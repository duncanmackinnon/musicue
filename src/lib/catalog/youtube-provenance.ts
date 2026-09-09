export type YouTubeViewProvenance = {
  demo: boolean;
  youtubeViewsVerified: boolean;
  youtubeViewCount: bigint | null;
};

/**
 * A stored number is not evidence by itself. Public catalogue rows are marked
 * only by the protected YouTube API refresh; the local-only private importer
 * performs its own live official-page association check. Fixture songs never
 * expose a view count.
 */
export function serializeVerifiedYouTubeViewCount(
  song: YouTubeViewProvenance,
): string | null {
  if (song.demo || !song.youtubeViewsVerified || song.youtubeViewCount === null) {
    return null;
  }
  return song.youtubeViewCount.toString();
}

export function allowsDemoPopularityBypass(
  demo: boolean | null | undefined,
  allowDemoCatalogue = process.env.ALLOW_DEMO_CATALOGUE,
): boolean {
  return demo === true && allowDemoCatalogue === "true";
}

export type YouTubeAssociationChanges = {
  title?: boolean;
  titleVariants?: boolean;
  primaryArtist?: boolean;
  artistAliases?: boolean;
  releaseYear?: boolean;
  videoId?: boolean;
  externalUrl?: boolean;
};

export function resetYouTubeStatisticsWhenAssociationChanges(
  changes: YouTubeAssociationChanges,
): Record<string, never> | {
  youtubeViewCount: null;
  youtubeViewsUpdatedAt: null;
  youtubeViewsVerified: false;
} {
  if (!Object.values(changes).some(Boolean)) return {};
  return {
    youtubeViewCount: null,
    youtubeViewsUpdatedAt: null,
    youtubeViewsVerified: false,
  };
}

export function verifiedYouTubeVideoUrl(input: {
  demo: boolean;
  youtubeViewsVerified: boolean;
  youtubeVideoId: string | null;
}): string | null {
  if (
    input.demo
    || !input.youtubeViewsVerified
    || !input.youtubeVideoId
    || !/^[A-Za-z0-9_-]{11}$/u.test(input.youtubeVideoId)
  ) {
    return null;
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(input.youtubeVideoId)}`;
}
