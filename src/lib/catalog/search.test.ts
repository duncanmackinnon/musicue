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
  },
  {
    id: "two",
    title: "Ode to Joy",
    normalizedTitle: "ode to joy",
    artist: "Ludwig van Beethoven",
    normalizedArtist: "ludwig van beethoven",
    titleAliases: ["An die Freude"],
    artistAliases: ["Beethoven"],
  },
];

describe("rankCatalogueMatches", () => {
  it("prioritizes prefix matches and explicit aliases", () => {
    expect(rankCatalogueMatches(songs, "ode").map((song) => song.id)).toEqual(["two"]);
    expect(rankCatalogueMatches(songs, "beethoven").map((song) => song.id)).toEqual(["two"]);
  });

  it("rejects one-character searches", () => {
    expect(rankCatalogueMatches(songs, "o")).toEqual([]);
  });
});
