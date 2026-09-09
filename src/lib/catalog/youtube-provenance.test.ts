import { describe, expect, it } from "vitest";

import {
  resetYouTubeStatisticsWhenAssociationChanges,
  serializeVerifiedYouTubeViewCount,
  verifiedYouTubeVideoUrl,
} from "@/lib/catalog/youtube-provenance";

describe("serializeVerifiedYouTubeViewCount", () => {
  it("serializes only API-verified normal-song statistics", () => {
    expect(serializeVerifiedYouTubeViewCount({
      demo: false,
      youtubeViewsVerified: true,
      youtubeViewCount: BigInt(123_456_789),
    })).toBe("123456789");
  });

  it("does not present an arbitrary unverified database value", () => {
    expect(serializeVerifiedYouTubeViewCount({
      demo: false,
      youtubeViewsVerified: false,
      youtubeViewCount: BigInt(999_999_999),
    })).toBeNull();
  });

  it("never presents fixture-song views, even if the database marks them verified", () => {
    expect(serializeVerifiedYouTubeViewCount({
      demo: true,
      youtubeViewsVerified: true,
      youtubeViewCount: BigInt(999_999_999),
    })).toBeNull();
  });

  it.each([
    "title",
    "titleVariants",
    "primaryArtist",
    "artistAliases",
    "releaseYear",
    "videoId",
    "externalUrl",
  ] as const)("clears count, timestamp, and provenance when %s changes", (field) => {
    const cleared = {
      youtubeViewCount: null,
      youtubeViewsUpdatedAt: null,
      youtubeViewsVerified: false,
    };
    expect(resetYouTubeStatisticsWhenAssociationChanges({ [field]: true })).toEqual(cleared);
  });

  it("preserves provenance when association fields are resubmitted unchanged", () => {
    expect(resetYouTubeStatisticsWhenAssociationChanges({
      title: false,
      primaryArtist: false,
      artistAliases: false,
      releaseYear: false,
      videoId: false,
    })).toEqual({});
  });

  it("derives a selected-video link only from verified normal-song provenance", () => {
    expect(verifiedYouTubeVideoUrl({
      demo: false,
      youtubeViewsVerified: true,
      youtubeVideoId: "testVideo01",
    })).toBe("https://www.youtube.com/watch?v=testVideo01");
    expect(verifiedYouTubeVideoUrl({
      demo: false,
      youtubeViewsVerified: false,
      youtubeVideoId: "testVideo01",
    })).toBeNull();
    expect(verifiedYouTubeVideoUrl({
      demo: true,
      youtubeViewsVerified: true,
      youtubeVideoId: "testVideo01",
    })).toBeNull();
  });
});
