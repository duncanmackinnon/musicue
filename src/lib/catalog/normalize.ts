const APOSTROPHES = /[\u2018\u2019\u02bc\u2032`´]/gu;
const DASHES = /[\u2010-\u2015\u2212]/gu;
const NON_WORD = /[^\p{L}\p{N}\s]/gu;

/**
 * Canonical comparison form for catalogue search and exact answers.
 * NFKC and case-folding are applied while diacritics remain significant.
 */
export function normalizeCatalogueText(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replace(APOSTROPHES, "'")
    .replace(DASHES, "-")
    .replace(/&/gu, " and ")
    .replace(/['-]/gu, " ")
    .replace(NON_WORD, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function titleArtistVariants(title: string, artistNames: readonly string[]): Set<string> {
  const titleKey = normalizeCatalogueText(title);
  const variants = new Set<string>([titleKey]);

  for (const artistName of artistNames) {
    const artistKey = normalizeCatalogueText(artistName);
    variants.add(normalizeCatalogueText(`${titleKey} ${artistKey}`));
    variants.add(normalizeCatalogueText(`${titleKey} by ${artistKey}`));
    variants.add(normalizeCatalogueText(`${artistKey} ${titleKey}`));
  }

  return variants;
}

export type ExactAnswerRecord = {
  title: string;
  titleAliases?: readonly string[];
  artist: string;
  artistAliases?: readonly string[];
};

export function acceptedAnswerKeys(answer: ExactAnswerRecord): Set<string> {
  const artists = [answer.artist, ...(answer.artistAliases ?? [])];
  const titles = [answer.title, ...(answer.titleAliases ?? [])];
  const result = new Set<string>();

  for (const title of titles) {
    for (const key of titleArtistVariants(title, artists)) {
      result.add(key);
    }
  }

  return result;
}

export function isExactAnswer(value: string, answer: ExactAnswerRecord): boolean {
  return acceptedAnswerKeys(answer).has(normalizeCatalogueText(value));
}
