import type { NextRequest } from "next/server";

import { youtubeVideoMatchesSong } from "@/lib/catalog/youtube-association";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson } from "@/lib/server/http";
import {
  fetchYouTubeVideoStatistics,
  YouTubeMetadataError,
} from "@/lib/server/youtube";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const { id } = await params;
  const db = await database();
  const song = await db.song.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      youtubeVideoId: true,
      externalUrl: true,
      updatedAt: true,
      answerVariants: {
        where: { kind: "TITLE" },
        select: { value: true },
      },
      artist: {
        select: {
          name: true,
          aliases: { select: { value: true } },
        },
      },
    },
  });
  if (!song) {
    return noStoreJson({ error: { code: "NOT_FOUND", message: "Song not found" } }, { status: 404 });
  }
  if (!song.youtubeVideoId) {
    return noStoreJson({
      error: { code: "YOUTUBE_VIDEO_REQUIRED", message: "Save a YouTube source video ID before refreshing views" },
    }, { status: 422 });
  }

  try {
    const statistics = await fetchYouTubeVideoStatistics(song.youtubeVideoId);
    if (!youtubeVideoMatchesSong({
      songTitles: [song.title, ...song.answerVariants.map((variant) => variant.value)],
      artistNames: [song.artist.name, ...song.artist.aliases.map((alias) => alias.value)],
      videoTitle: statistics.videoTitle,
      channelTitle: statistics.channelTitle,
    })) {
      return noStoreJson({
        error: {
          code: "VIDEO_SONG_MISMATCH",
          message: "The selected YouTube video does not match this song and artist",
        },
      }, { status: 422 });
    }
    const update = await db.song.updateMany({
      where: {
        id: song.id,
        youtubeVideoId: song.youtubeVideoId,
        updatedAt: song.updatedAt,
      },
      data: {
        youtubeViewCount: statistics.viewCount,
        youtubeViewsUpdatedAt: statistics.fetchedAt,
        youtubeViewsVerified: true,
        externalUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(song.youtubeVideoId)}`,
      },
    });
    if (update.count !== 1) {
      return noStoreJson({
        error: {
          code: "YOUTUBE_VIDEO_CHANGED",
          message: "The saved YouTube video changed while views were being refreshed; retry the refresh",
        },
      }, { status: 409 });
    }
    const updated = await db.song.findUniqueOrThrow({
      where: { id: song.id },
      select: {
        youtubeVideoId: true,
        youtubeViewCount: true,
        youtubeViewsUpdatedAt: true,
        youtubeViewsVerified: true,
        externalUrl: true,
      },
    });
    return noStoreJson({
      youtubeVideoId: updated.youtubeVideoId,
      youtubeViewCount: updated.youtubeViewCount?.toString() ?? null,
      youtubeViewsUpdatedAt: updated.youtubeViewsUpdatedAt?.toISOString() ?? null,
      youtubeViewsVerified: updated.youtubeViewsVerified,
      externalUrl: updated.externalUrl,
    });
  } catch (error) {
    if (error instanceof YouTubeMetadataError) {
      const status = error.code === "VIDEO_NOT_FOUND"
        ? 404
        : error.code === "NOT_CONFIGURED"
          ? 503
          : 502;
      return noStoreJson({ error: { code: error.code, message: error.message } }, { status });
    }
    throw error;
  }
}
