export const productConfig = {
  name: "MusiCue",
  shortName: "MusiCue",
  description: "Guess the song as its musical layers join the mix.",
  sharePrefix: "MusiCue Daily",
  canonicalTimeZone: "UTC",
  manifest: {
    id: "/",
    startUrl: "/play/today",
    scope: "/",
    backgroundColor: "#080b14",
    themeColor: "#080b14",
    categories: ["games", "music", "entertainment"],
  },
  features: {
    daily: true,
    practice: true,
    packs: true,
    party: true,
    statistics: true,
    administration: true,
    serviceWorker: true,
  },
  scoring: {
    base: 1_000,
    extraStemPenalty: 125,
    wrongGuessPenalty: 50,
    defaultHintPenalty: 75,
    minimumSolvedScore: 100,
  },
  limits: {
    minStems: 2,
    maxStems: 6,
    maxStemBytes: 50 * 1024 * 1024,
    maxArtworkBytes: 8 * 1024 * 1024,
    stemDurationToleranceMs: 50,
    mediaGrantSeconds: 5 * 60,
    percentileMinimumAttempts: 20,
  },
  publication: {
    popularity: {
      // This is the API-reported count for the exact YouTube video attached
      // to the catalogue row. The Data API does not prove that an uploader is
      // an official artist/label channel, so the product must not claim it
      // does.
      metric: "SELECTED_YOUTUBE_VIDEO_VIEWS",
      refreshTimeoutMs: 10_000,
      tiers: [
        { minimumReleaseYear: 2000, minimumVideoViews: 10_000_000 },
        { minimumReleaseYear: 1980, minimumVideoViews: 50_000_000 },
        { minimumReleaseYear: 1970, minimumVideoViews: 101_000_000 },
        { minimumReleaseYear: null, minimumVideoViews: 500_000_000 },
      ],
    },
  },
  storageKeys: {
    settings: "musicue.settings.v1",
    statistics: "musicue.statistics.v1",
    party: "musicue.party.v1",
  },
} as const;

export type ProductConfig = typeof productConfig;
