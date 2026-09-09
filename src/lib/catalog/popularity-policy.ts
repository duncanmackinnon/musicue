import { productConfig } from "@/config/product";

export type PopularityPublicationInput = {
  releaseYear: number | null | undefined;
  videoViews: number | bigint | null | undefined;
};

function isValidReleaseYear(releaseYear: number): boolean {
  return Number.isInteger(releaseYear) && releaseYear > 0;
}

function normalizedViewCount(
  videoViews: number | bigint,
): bigint | null {
  if (typeof videoViews === "bigint") {
    return videoViews >= BigInt(0) ? videoViews : null;
  }

  if (
    !Number.isSafeInteger(videoViews) ||
    videoViews < 0
  ) {
    return null;
  }

  return BigInt(videoViews);
}

export function minimumVideoViewsForReleaseYear(
  releaseYear: number,
): number {
  if (!isValidReleaseYear(releaseYear)) {
    throw new RangeError("Release year must be a positive integer.");
  }

  const tier = productConfig.publication.popularity.tiers.find(
    (candidate) =>
      candidate.minimumReleaseYear === null ||
      releaseYear >= candidate.minimumReleaseYear,
  );

  if (!tier) {
    throw new Error("Popularity publication tiers must include a fallback.");
  }

  return tier.minimumVideoViews;
}

export function meetsPopularityPublicationPolicy({
  releaseYear,
  videoViews,
}: PopularityPublicationInput): boolean {
  if (
    releaseYear === null ||
    releaseYear === undefined ||
    !isValidReleaseYear(releaseYear) ||
    videoViews === null ||
    videoViews === undefined
  ) {
    return false;
  }

  const views = normalizedViewCount(videoViews);
  if (views === null) return false;

  return (
    views >= BigInt(minimumVideoViewsForReleaseYear(releaseYear))
  );
}
