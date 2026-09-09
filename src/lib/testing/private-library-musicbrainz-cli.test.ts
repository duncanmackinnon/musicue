import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseMusicBrainzEvidenceArguments } from "../../../scripts/hydrate-private-library-musicbrainz";

describe("MusicBrainz evidence CLI", () => {
  it("uses resumable private-library defaults", () => {
    expect(parseMusicBrainzEvidenceArguments([])).toEqual({
      help: false,
      inventoryPath: "var/private-library/inventory.v1.json",
      youtubePath: "var/private-library/youtube.v1.json",
      suggestionsPath: "var/private-library/identity-suggestions.v1.json",
      cachePath: "var/private-library/musicbrainz-search-cache.v1.json",
      outputPath: "var/private-library/release-evidence.v1.json",
      limit: 25,
      refresh: false,
    });
  });

  it("parses explicit paths, refresh, and the documented search limit", () => {
    expect(parseMusicBrainzEvidenceArguments([
      "--inventory", "one.json",
      "--youtube", "two.json",
      "--suggestions", "three.json",
      "--cache", "cache.json",
      "--output", "output.json",
      "--limit", "100",
      "--refresh",
    ])).toMatchObject({
      inventoryPath: "one.json",
      youtubePath: "two.json",
      suggestionsPath: "three.json",
      cachePath: "cache.json",
      outputPath: "output.json",
      limit: 100,
      refresh: true,
    });
  });

  it("rejects unknown options and missing values", () => {
    expect(() => parseMusicBrainzEvidenceArguments(["--wat"])).toThrow(
      "Unknown MusicBrainz evidence option",
    );
    expect(() => parseMusicBrainzEvidenceArguments(["--output"])).toThrow(
      "--output requires a value",
    );
  });
});
