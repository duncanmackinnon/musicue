import { describe, expect, it } from "vitest";

import { privateLibraryInventorySchema } from "@/lib/catalog/private-library-inventory";

function entry(videoId: string, relativePath: string, shaDigit: string) {
  return {
    youtubeVideoId: videoId,
    source: {
      relativePath,
      sha256: shaDigit.repeat(64),
      bytes: 10,
      extension: ".mp3",
      durationSeconds: 120,
      sampleRateHz: 48_000,
      channels: 2,
      excerptStartSeconds: 10,
    },
    status: "AWAITING_METADATA",
  };
}

describe("private-library inventory contract", () => {
  it("accepts sorted exact source-to-video associations", () => {
    expect(privateLibraryInventorySchema.parse({
      schemaVersion: 1,
      sourceRoot: "var/source-audio/private",
      entries: [
        entry("A0000000000", "Artist - Song [A0000000000].mp3", "a"),
        entry("B0000000000", "Artist - Song [B0000000000].mp3", "b"),
      ],
    }).entries).toHaveLength(2);
  });

  it.each([
    "../outside.mp3",
    "/absolute.mp3",
    "C:/absolute.mp3",
    "nested\\windows.mp3",
  ])("rejects unsafe source path %s", (relativePath) => {
    expect(privateLibraryInventorySchema.safeParse({
      schemaVersion: 1,
      sourceRoot: "var/source-audio/private",
      entries: [entry("A0000000000", relativePath, "a")],
    }).success).toBe(false);
  });

  it("rejects duplicate IDs, normalized paths, and unsorted entries", () => {
    const duplicateId = {
      schemaVersion: 1,
      sourceRoot: "var/source-audio/private",
      entries: [
        entry("A0000000000", "Track.mp3", "a"),
        entry("A0000000000", "Other.mp3", "b"),
      ],
    };
    expect(privateLibraryInventorySchema.safeParse(duplicateId).success).toBe(false);

    const duplicatePath = {
      ...duplicateId,
      entries: [
        entry("A0000000000", "Track.mp3", "a"),
        entry("B0000000000", "track.mp3", "b"),
      ],
    };
    expect(privateLibraryInventorySchema.safeParse(duplicatePath).success).toBe(false);

    const unsorted = {
      ...duplicateId,
      entries: [
        entry("B0000000000", "B.mp3", "b"),
        entry("A0000000000", "A.mp3", "a"),
      ],
    };
    expect(privateLibraryInventorySchema.safeParse(unsorted).success).toBe(false);
  });
});
