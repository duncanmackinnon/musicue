import { normalizeCatalogueText } from "@/lib/catalog/normalize";

export type SearchableSong = {
  id: string;
  title: string;
  normalizedTitle: string;
  artist: string;
  normalizedArtist: string;
  titleAliases: readonly string[];
  artistAliases: readonly string[];
};

export function rankCatalogueMatches(
  songs: readonly SearchableSong[],
  query: string,
  limit = 8,
): SearchableSong[] {
  const key = normalizeCatalogueText(query);
  if (key.length < 2) return [];

  return songs
    .map((song) => {
      const fields = [
        song.normalizedTitle,
        song.normalizedArtist,
        ...song.titleAliases.map(normalizeCatalogueText),
        ...song.artistAliases.map(normalizeCatalogueText),
      ];
      const exact = fields.some((field) => field === key);
      const prefix = fields.some((field) => field.startsWith(key));
      const includes = fields.some((field) => field.includes(key));
      const displayIncludes = normalizeCatalogueText(`${song.title} ${song.artist}`).includes(key);
      const score = exact ? 0 : prefix ? 1 : includes ? 2 : displayIncludes ? 3 : 99;
      return { song, score };
    })
    .filter(({ score }) => score < 99)
    .sort((a, b) => a.score - b.score || a.song.title.localeCompare(b.song.title))
    .slice(0, Math.max(0, limit))
    .map(({ song }) => song);
}
