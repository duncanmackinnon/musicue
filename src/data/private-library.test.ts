import { describe, expect, it } from "vitest";

import { normalizeCatalogueText } from "@/lib/catalog/normalize";

import { PRIVATE_LIBRARY_SONGS } from "./private-library";

describe("private library metadata", () => {
  it("contains the five researched contemporary tracks", () => {
    expect(PRIVATE_LIBRARY_SONGS.map((track) => ({
      title: track.title,
      artist: track.artist,
      releaseYear: track.releaseYear,
      youtubeVideoId: track.youtubeVideoId,
    }))).toEqual([
      {
        title: "Blinding Lights",
        artist: "The Weeknd",
        releaseYear: 2019,
        youtubeVideoId: "4NRXx6U8ABQ",
      },
      {
        title: "Shape of You",
        artist: "Ed Sheeran",
        releaseYear: 2017,
        youtubeVideoId: "JGwWNGJdvx8",
      },
      {
        title: "Uptown Funk",
        artist: "Mark Ronson feat. Bruno Mars",
        releaseYear: 2014,
        youtubeVideoId: "OPf0YbXqDm0",
      },
      {
        title: "bad guy",
        artist: "Billie Eilish",
        releaseYear: 2019,
        youtubeVideoId: "DyDfgMOUjCI",
      },
      {
        title: "As It Was",
        artist: "Harry Styles",
        releaseYear: 2022,
        youtubeVideoId: "H5v3kku4y6Q",
      },
    ]);

    expect(new Set(PRIVATE_LIBRARY_SONGS.map((track) => track.id)).size).toBe(5);
    expect(new Set(PRIVATE_LIBRARY_SONGS.map((track) => track.slug)).size).toBe(5);
  });

  it("keeps every record private and publication-blocked", () => {
    for (const track of PRIVATE_LIBRARY_SONGS) {
      expect(track.catalogueStatus).toBe("PRIVATE");
      expect(track.rights).toMatchObject({
        status: "INTERNAL_TESTING",
        visibility: "PRIVATE",
        publicationAllowed: false,
        evidence: null,
      });
      expect(track.rights.rationale).toContain("No composition");
    }
  });

  it("stores only official identifiers and leaves view counts to live verification", () => {
    for (const track of PRIVATE_LIBRARY_SONGS) {
      expect(track.releaseYear).toBeGreaterThanOrEqual(2000);
      expect(track.releaseYearEvidenceUrl).toMatch(/^https:\/\//u);
      expect(track.youtubeVideoId).toMatch(/^[A-Za-z0-9_-]{11}$/u);
      expect(track.officialVideoUrl).toBe(
        `https://www.youtube.com/watch?v=${track.youtubeVideoId}`,
      );
      expect(track).not.toHaveProperty("viewAuditBaseline");
    }
  });

  it("has exact aliases, spoiler-safe hints, and contiguous four-to-six layer plans", () => {
    for (const track of PRIVATE_LIBRARY_SONGS) {
      const normalizedAliases = track.aliases.map(normalizeCatalogueText);
      expect(normalizedAliases).toContain(normalizeCatalogueText(track.title));
      expect(new Set(normalizedAliases).size).toBe(normalizedAliases.length);

      expect(track.hints.map((hint) => hint.position)).toEqual([1, 2, 3]);
      for (const hint of track.hints) {
        expect(hint.penalty).toBe(75);
        expect(normalizeCatalogueText(hint.content)).not.toContain(
          normalizeCatalogueText(track.title),
        );
        expect(normalizeCatalogueText(hint.content)).not.toContain(
          normalizeCatalogueText(track.artist),
        );
      }

      expect(track.stems.length).toBeGreaterThanOrEqual(4);
      expect(track.stems.length).toBeLessThanOrEqual(6);
      expect(track.stems.map((layer) => layer.slot)).toEqual(
        Array.from({ length: track.stems.length }, (_, index) => index + 1),
      );
      expect(track.stems.map((layer) => layer.instrument)).toEqual([
        "Drums",
        "Bass",
        "Accompaniment",
        "Vocals",
      ]);
    }
  });
});
