import { normalizeCatalogueText } from "@/lib/catalog/normalize";

export type YouTubeSongAssociation = {
  songTitles: readonly string[];
  artistNames: readonly string[];
  videoTitle: string;
  channelTitle: string;
};

function containsNormalizedPhrase(haystack: string, needle: string): boolean {
  const normalizedHaystack = normalizeCatalogueText(haystack);
  const normalizedNeedle = normalizeCatalogueText(needle);
  if (!normalizedHaystack || !normalizedNeedle) return false;
  return ` ${normalizedHaystack} `.includes(` ${normalizedNeedle} `);
}

function containsArtistIdentity(haystack: string, artist: string): boolean {
  if (containsNormalizedPhrase(haystack, artist)) return true;
  const compactHaystack = normalizeCatalogueText(haystack).replaceAll(" ", "");
  const compactArtist = normalizeCatalogueText(artist).replaceAll(" ", "");
  if (!compactArtist) return false;
  if (compactHaystack === compactArtist) return true;
  return ["vevo", "topic", "official", "officialchannel"].some(
    (suffix) => compactHaystack === compactArtist + suffix,
  );
}

/**
 * Associates one API-returned video with one catalogue song. The title must
 * contain the complete normalized song title, while the primary artist or an
 * explicit alias must occur in either the video or channel title. Compact
 * artist matching permits channel suffixes such as VEVO and Topic.
 */
export function youtubeVideoMatchesSong(input: YouTubeSongAssociation): boolean {
  if (!input.songTitles.some((title) => containsNormalizedPhrase(input.videoTitle, title))) {
    return false;
  }
  return input.artistNames.some((artist) =>
    containsArtistIdentity(input.videoTitle, artist)
    || containsArtistIdentity(input.channelTitle, artist));
}
