import { normalizeCatalogueText } from "@/lib/catalog/normalize";

export type SearchableSong = {
  id: string;
  title: string;
  normalizedTitle: string;
  artist: string;
  normalizedArtist: string;
  titleAliases: readonly string[];
  artistAliases: readonly string[];
  youtubeViewCount?: bigint | number | null;
};

type SearchField = {
  key: string;
  priority: number;
};

const COMBINING_MARKS = /\p{M}/gu;

/**
 * Search is intentionally more forgiving than answer validation. Diacritics
 * remain significant for exact answers, while autocomplete may bridge them.
 */
function searchKey(value: string): string {
  return normalizeCatalogueText(value)
    .normalize("NFD")
    .replace(COMBINING_MARKS, "");
}

function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  const matrix = Array.from(
    { length: left.length + 1 },
    (_, row) => Array.from({ length: right.length + 1 }, (_, column) => row === 0 ? column : column === 0 ? row : 0),
  );

  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = left[row - 1] === right[column - 1] ? 0 : 1;
      let distance = Math.min(
        matrix[row - 1]![column]! + 1,
        matrix[row]![column - 1]! + 1,
        matrix[row - 1]![column - 1]! + substitution,
      );

      // Optimal-string-alignment transposition catches common mobile typos.
      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        distance = Math.min(distance, matrix[row - 2]![column - 2]! + 1);
      }
      matrix[row]![column] = distance;
    }
  }

  return matrix[left.length]![right.length]!;
}

function tokenCost(queryToken: string, candidateToken: string): number {
  if (queryToken === candidateToken) return 0;
  if (candidateToken.startsWith(queryToken)) {
    return 0.08 + Math.min(0.08, (candidateToken.length - queryToken.length) * 0.004);
  }
  if (queryToken.length >= 3 && candidateToken.includes(queryToken)) {
    return 0.18 + Math.min(0.08, candidateToken.indexOf(queryToken) * 0.01);
  }
  if (queryToken.length < 3 || candidateToken.length < 3) return Number.POSITIVE_INFINITY;

  const longest = Math.max(queryToken.length, candidateToken.length);
  const maximumDistance = longest >= 8 ? 2 : 1;
  const distance = editDistance(queryToken, candidateToken);
  return distance <= maximumDistance
    ? 0.3 + distance / longest
    : Number.POSITIVE_INFINITY;
}

function scoreField(field: SearchField, query: string, queryTokens: readonly string[]): number {
  if (!field.key) return Number.POSITIVE_INFINITY;
  if (field.key === query) return field.priority;
  if (field.key.startsWith(query)) return 4 + field.priority;
  if (field.key.includes(query)) return 8 + field.priority;

  const compactField = field.key.replaceAll(" ", "");
  const compactQuery = query.replaceAll(" ", "");
  if (compactQuery.length >= 4) {
    if (compactField === compactQuery) return 2 + field.priority;
    if (compactField.startsWith(compactQuery)) return 6 + field.priority;
    if (compactField.includes(compactQuery)) return 10 + field.priority;
  }

  const candidateTokens = field.key.split(" ").filter(Boolean);
  const costs = queryTokens.map((queryToken) => Math.min(
    ...candidateTokens.map((candidateToken) => tokenCost(queryToken, candidateToken)),
  ));
  if (costs.some((cost) => !Number.isFinite(cost))) return Number.POSITIVE_INFINITY;

  const averageCost = costs.reduce((total, cost) => total + cost, 0) / costs.length;
  return 12 + field.priority + averageCost * 10;
}

function songSearchFields(song: SearchableSong): SearchField[] {
  const title = searchKey(song.normalizedTitle || song.title);
  const artist = searchKey(song.normalizedArtist || song.artist);
  const titleAliases = song.titleAliases.map(searchKey).filter(Boolean);
  const artistAliases = song.artistAliases.map(searchKey).filter(Boolean);
  const allTerms = [...new Set([title, artist, ...titleAliases, ...artistAliases])];

  return [
    { key: title, priority: 0 },
    ...titleAliases.map((key) => ({ key, priority: 3 })),
    { key: `${title} ${artist}`.trim(), priority: 6 },
    { key: `${artist} ${title}`.trim(), priority: 7 },
    { key: allTerms.join(" "), priority: 8 },
    { key: artist, priority: 10 },
    ...artistAliases.map((key) => ({ key, priority: 12 })),
  ];
}

function comparePopularity(left: SearchableSong, right: SearchableSong): number {
  const leftViews = BigInt(left.youtubeViewCount ?? 0);
  const rightViews = BigInt(right.youtubeViewCount ?? 0);
  return leftViews === rightViews ? 0 : leftViews > rightViews ? -1 : 1;
}

export function rankCatalogueMatches(
  songs: readonly SearchableSong[],
  query: string,
  limit = 8,
): SearchableSong[] {
  const key = searchKey(query);
  if (key.length < 2 || key.length > 120) return [];
  const queryTokens = key.split(" ").filter(Boolean);

  return songs
    .map((song) => {
      const score = Math.min(
        ...songSearchFields(song).map((field) => scoreField(field, key, queryTokens)),
      );
      return { song, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) =>
      a.score - b.score ||
      comparePopularity(a.song, b.song) ||
      a.song.title.localeCompare(b.song.title) ||
      a.song.artist.localeCompare(b.song.artist))
    .slice(0, Math.max(0, limit))
    .map(({ song }) => song);
}
