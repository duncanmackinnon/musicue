import { describe, expect, it } from "vitest";
import {
  meetsPopularityPublicationPolicy,
  minimumVideoViewsForReleaseYear,
} from "@/lib/catalog/popularity-policy";

describe("minimumVideoViewsForReleaseYear", () => {
  it.each([
    [2026, 10_000_000],
    [2000, 10_000_000],
    [1999, 50_000_000],
    [1980, 50_000_000],
    [1979, 101_000_000],
    [1970, 101_000_000],
    [1969, 500_000_000],
    [1900, 500_000_000],
  ])("maps release year %i to a %i-view minimum", (releaseYear, minimumViews) => {
    expect(minimumVideoViewsForReleaseYear(releaseYear)).toBe(
      minimumViews,
    );
  });

  it.each([0, -1, 1999.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid release year %s",
    (releaseYear) => {
      expect(() => minimumVideoViewsForReleaseYear(releaseYear)).toThrow(
        RangeError,
      );
    },
  );
});

describe("meetsPopularityPublicationPolicy", () => {
  it.each([
    [2000, 10_000_000],
    [1980, 50_000_000],
    [1970, 101_000_000],
    [1969, 500_000_000],
  ])("accepts the inclusive minimum for a %i release", (releaseYear, views) => {
    expect(
      meetsPopularityPublicationPolicy({
        releaseYear,
        videoViews: views,
      }),
    ).toBe(true);
  });

  it.each([
    [2000, 9_999_999],
    [1980, 49_999_999],
    [1970, 100_999_999],
    [1969, 499_999_999],
  ])("rejects one view below the minimum for a %i release", (releaseYear, views) => {
    expect(
      meetsPopularityPublicationPolicy({
        releaseYear,
        videoViews: views,
      }),
    ).toBe(false);
  });

  it("accepts view counts above the applicable minimum", () => {
    expect(
      meetsPopularityPublicationPolicy({
        releaseYear: 1975,
        videoViews: BigInt(750_000_000),
      }),
    ).toBe(true);
  });

  it.each([
    { releaseYear: undefined, videoViews: 500_000_000 },
    { releaseYear: 2001, videoViews: undefined },
    { releaseYear: -1, videoViews: 500_000_000 },
    { releaseYear: 2001, videoViews: -1 },
    { releaseYear: 2001, videoViews: Number.NaN },
  ])("rejects missing or invalid metadata: %o", (input) => {
    expect(meetsPopularityPublicationPolicy(input)).toBe(false);
  });
});
