import { describe, expect, it } from "vitest";
import { rankCatalogueMatches } from "@/lib/catalog/search";

const songs = [
  {
    id: "one",
    title: "The Entertainer",
    normalizedTitle: "the entertainer",
    artist: "Scott Joplin",
    normalizedArtist: "scott joplin",
    titleAliases: [],
    artistAliases: [],
    youtubeViewCount: 100_000_000,
  },
  {
    id: "two",
    title: "Ode to Joy",
    normalizedTitle: "ode to joy",
    artist: "Ludwig van Beethoven",
    normalizedArtist: "ludwig van beethoven",
    titleAliases: ["An die Freude"],
    artistAliases: ["Beethoven"],
    youtubeViewCount: 200_000_000,
  },
  {
    id: "three",
    title: "bad guy",
    normalizedTitle: "bad guy",
    artist: "Billie Eilish",
    normalizedArtist: "billie eilish",
    titleAliases: [],
    artistAliases: [],
    youtubeViewCount: 2_000_000_000,
  },
  {
    id: "four",
    title: "Billie Jean",
    normalizedTitle: "billie jean",
    artist: "Michael Jackson",
    normalizedArtist: "michael jackson",
    titleAliases: [],
    artistAliases: ["MJ"],
    youtubeViewCount: 1_500_000_000,
  },
  {
    id: "five",
    title: "Seven Nation Army",
    normalizedTitle: "seven nation army",
    artist: "The White Stripes",
    normalizedArtist: "the white stripes",
    titleAliases: [],
    artistAliases: [],
    youtubeViewCount: 800_000_000,
  },
  {
    id: "six",
    title: "Halo",
    normalizedTitle: "halo",
    artist: "Beyoncé",
    normalizedArtist: "beyoncé",
    titleAliases: [],
    artistAliases: [],
    youtubeViewCount: 1_000_000_000,
  },
];

describe("rankCatalogueMatches", () => {
  it("prioritizes prefix matches and explicit aliases", () => {
    expect(rankCatalogueMatches(songs, "ode").map((song) => song.id)).toEqual(["two"]);
    expect(rankCatalogueMatches(songs, "beethoven").map((song) => song.id)).toEqual(["two"]);
  });

  it("matches incomplete title and artist tokens in any order", () => {
    expect(rankCatalogueMatches(songs, "bill eil").map((song) => song.id)).toEqual(["three"]);
    expect(rankCatalogueMatches(songs, "stripes seven").map((song) => song.id)).toEqual(["five"]);
    expect(rankCatalogueMatches(songs, "sevennation").map((song) => song.id)).toEqual(["five"]);
  });

  it("tolerates common spelling and transposition mistakes", () => {
    expect(rankCatalogueMatches(songs, "seven natoin armi").map((song) => song.id)).toEqual(["five"]);
    expect(rankCatalogueMatches(songs, "white strpes").map((song) => song.id)).toEqual(["five"]);
  });

  it("makes autocomplete accent-insensitive without changing exact-answer rules", () => {
    expect(rankCatalogueMatches(songs, "beyonce").map((song) => song.id)).toEqual(["six"]);
  });

  it("keeps title matches ahead of broader artist matches", () => {
    expect(rankCatalogueMatches(songs, "billie").map((song) => song.id)).toEqual(["four", "three"]);
  });

  it("uses verified popularity to order equally relevant adjacent options", () => {
    const artistSongs = [
      songs[2]!,
      {
        ...songs[2]!,
        id: "seven",
        title: "Birds of a Feather",
        normalizedTitle: "birds of a feather",
        youtubeViewCount: 3_000_000_000,
      },
    ];
    expect(rankCatalogueMatches(artistSongs, "billie eilish").map((song) => song.id)).toEqual(["seven", "three"]);
  });

  it("does not return unrelated catalogue entries", () => {
    expect(rankCatalogueMatches(songs, "zzzzzz")).toEqual([]);
  });

  it("rejects one-character searches", () => {
    expect(rankCatalogueMatches(songs, "o")).toEqual([]);
  });

  it("bounds pathological query lengths", () => {
    expect(rankCatalogueMatches(songs, "a".repeat(121))).toEqual([]);
  });
});
