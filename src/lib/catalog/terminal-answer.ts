import {
  serializeVerifiedYouTubeViewCount,
  verifiedYouTubeVideoUrl,
} from "@/lib/catalog/youtube-provenance";
import type { AnswerDetails } from "@/types/game";

export type TerminalAnswerSource = {
  title: string;
  artist: string;
  album: string | null;
  releaseYear: number | null;
  youtubeViewCount: bigint | null;
  youtubeViewsVerified: boolean;
  youtubeVideoId: string | null;
  demo: boolean;
  genre: string;
  artworkUrl: string | null;
  externalUrl: string | null;
};

export function buildTerminalAnswerDetails(source: TerminalAnswerSource): AnswerDetails {
  const selectedVideoUrl = verifiedYouTubeVideoUrl(source);
  return {
    title: source.title,
    artist: source.artist,
    album: source.album,
    releaseYear: source.releaseYear,
    youtubeViewCount: serializeVerifiedYouTubeViewCount(source),
    genre: source.genre,
    artworkUrl: source.artworkUrl,
    externalUrl: selectedVideoUrl ?? source.externalUrl,
  };
}
