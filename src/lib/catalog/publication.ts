import type { PublishIssue, PublishValidationReport } from "@/types/game";
import { productConfig } from "@/config/product";
import {
  meetsPopularityPublicationPolicy,
  minimumVideoViewsForReleaseYear,
} from "@/lib/catalog/popularity-policy";
import { allowsDemoPopularityBypass } from "@/lib/catalog/youtube-provenance";

export const PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX =
  "musicue-production-draft-unreviewed-toolchain-v1:";

export function productionDraftSourceFingerprint(input: {
  artifactFingerprint: string;
  catalogueApprovalFingerprint: string;
}): string {
  if (
    !/^[a-f\d]{64}$/u.test(input.artifactFingerprint)
    || !/^[a-f\d]{64}$/u.test(input.catalogueApprovalFingerprint)
  ) {
    throw new Error("Production draft source fingerprints require lowercase SHA-256 values.");
  }
  return `${PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX}`
    + `${input.catalogueApprovalFingerprint}:${input.artifactFingerprint}`;
}

export function requiresProductionToolchainPublicationReview(
  sourceFingerprint: string | null | undefined,
): boolean {
  return sourceFingerprint?.startsWith(PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX) === true;
}

export type RightsInput = {
  status: "ORIGINAL" | "PUBLIC_DOMAIN" | "LICENSED" | "INTERNAL_TESTING" | "RIGHTS_UNKNOWN" | string;
  sourceUrl?: string | null;
  jurisdiction?: string | null;
  creatorOwner?: string | null;
  arranger?: string | null;
  rationale?: string | null;
  licensor?: string | null;
  evidence?: string | null;
  validFrom?: Date | null;
  validUntil?: Date | null;
};

export function rightsPermitPublicAccess(rights: RightsInput | null | undefined, now = new Date()): boolean {
  if (!rights) return false;
  if (rights.status === "ORIGINAL") return Boolean(rights.creatorOwner?.trim());
  if (rights.status === "PUBLIC_DOMAIN") {
    return Boolean(rights.sourceUrl && rights.jurisdiction && rights.arranger && rights.rationale);
  }
  if (rights.status === "LICENSED") {
    return Boolean(
      rights.licensor
      && rights.evidence
      && rights.validUntil
      && rights.validUntil > now
      && (!rights.validFrom || rights.validFrom <= now),
    );
  }
  return false;
}

export type PublishStemInput = {
  slot: number;
  bytes: number;
  sampleRate: number;
  durationMs: number;
  checksumSha256?: string | null;
  trimStartMs?: number;
  trimEndMs?: number | null;
};

export function validatePublication(input: {
  rights?: RightsInput | null;
  catalogue?: {
    releaseYear?: number | null;
    youtubeVideoId?: string | null;
    youtubeViewCount?: number | bigint | null;
    youtubeViewsVerified?: boolean;
    demo?: boolean;
  } | null;
  stems: readonly PublishStemInput[];
  sourceFingerprint?: string | null;
  syncConfirmedAt?: Date | null;
  now?: Date;
}): PublishValidationReport {
  const issues: PublishIssue[] = [];
  const now = input.now ?? new Date();
  const sorted = [...input.stems].sort((a, b) => a.slot - b.slot);

  if (sorted.length < productConfig.limits.minStems || sorted.length > productConfig.limits.maxStems) {
    issues.push({ code: "STEM_COUNT", field: "stems", message: `Published arrangements require ${productConfig.limits.minStems}–${productConfig.limits.maxStems} stems.` });
  }
  sorted.forEach((stem, index) => {
    if (stem.slot !== index + 1) {
      issues.push({ code: "STEM_ORDER", field: "stems", message: "Stem slots must be contiguous and start at 1." });
    }
    if (stem.sampleRate !== 44_100) {
      issues.push({ code: "SAMPLE_RATE", field: `stems.${index}`, message: "Every stem must use 44.1 kHz audio." });
    }
    if (stem.bytes > productConfig.limits.maxStemBytes) {
      issues.push({ code: "STEM_SIZE", field: `stems.${index}`, message: "Each stem must be 50 MB or smaller." });
    }
    if (!stem.checksumSha256 || !/^[a-f\d]{64}$/iu.test(stem.checksumSha256)) {
      issues.push({ code: "CHECKSUM", field: `stems.${index}`, message: "Each stem requires a SHA-256 checksum." });
    }
  });
  if (sorted.length > 1) {
    const durations = sorted.map((stem) => stem.durationMs);
    if (Math.max(...durations) - Math.min(...durations) > productConfig.limits.stemDurationToleranceMs) {
      issues.push({ code: "DURATION_MISMATCH", field: "stems", message: `Stem durations must be within ${productConfig.limits.stemDurationToleranceMs} ms.` });
    }
  }
  if (sorted.length > 0) {
    const ranges = sorted.map((stem) => ({
      start: stem.trimStartMs ?? 0,
      end: stem.trimEndMs ?? stem.durationMs,
      duration: stem.durationMs,
    }));
    const sharedStart = ranges[0]!.start;
    const sharedEnd = ranges[0]!.end;
    if (ranges.some((range) => range.start !== sharedStart || range.end !== sharedEnd)) {
      issues.push({ code: "TRIM_MISMATCH", field: "stems", message: "Every stem must use the same trim range." });
    }
    if (sharedStart < 0 || sharedEnd <= sharedStart || ranges.some((range) => sharedEnd > range.duration)) {
      issues.push({ code: "INVALID_TRIM", field: "stems", message: "The shared trim range must fit inside every stem." });
    }
  }
  if (!input.syncConfirmedAt) {
    issues.push({ code: "SYNC_CONFIRMATION", field: "syncConfirmedAt", message: "Manual synchronization confirmation is required." });
  }
  if (requiresProductionToolchainPublicationReview(input.sourceFingerprint)) {
    issues.push({
      code: "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
      field: "sourceFingerprint",
      message: "This imported draft retains a toolchain licence-review hold and cannot be published.",
    });
  }

  const rights = input.rights;
  if (!rights || rights.status === "RIGHTS_UNKNOWN" || rights.status === "INTERNAL_TESTING") {
    issues.push({ code: "RIGHTS_BLOCKED", field: "rights.status", message: "Rights status does not permit public publication." });
  } else if (rights.status === "ORIGINAL" && !rights.creatorOwner?.trim()) {
    issues.push({ code: "RIGHTS_OWNER", field: "rights.creatorOwner", message: "Original works require a creator or owner." });
  } else if (rights.status === "PUBLIC_DOMAIN") {
    if (!rights.sourceUrl || !rights.jurisdiction || !rights.arranger || !rights.rationale) {
      issues.push({ code: "PUBLIC_DOMAIN_EVIDENCE", field: "rights", message: "Public-domain works require source, jurisdiction, arranger, and rationale." });
    }
  } else if (rights.status === "LICENSED") {
    if (
      !rights.licensor
      || !rights.evidence
      || !rights.validUntil
      || rights.validUntil <= now
      || (rights.validFrom !== undefined && rights.validFrom !== null && rights.validFrom > now)
    ) {
      issues.push({ code: "LICENSE_EVIDENCE", field: "rights", message: "Licensed works require licensor, evidence, and an unexpired term." });
    }
  } else if (!(["ORIGINAL", "PUBLIC_DOMAIN", "LICENSED"] as string[]).includes(rights.status)) {
    issues.push({ code: "RIGHTS_BLOCKED", field: "rights.status", message: "Unknown rights status does not permit publication." });
  }

  const catalogue = input.catalogue;
  if (!allowsDemoPopularityBypass(catalogue?.demo)) {
    if (!catalogue?.releaseYear) {
      issues.push({
        code: "RELEASE_YEAR_REQUIRED",
        field: "releaseYear",
        message: "A release year is required for the popularity gate.",
      });
    }
    if (!catalogue?.youtubeVideoId?.trim()) {
      issues.push({
        code: "OFFICIAL_VIDEO_REQUIRED",
        field: "youtubeVideoId",
        message: "Select the YouTube source video whose views should be counted.",
      });
    }
    if (catalogue?.youtubeViewCount === null || catalogue?.youtubeViewCount === undefined) {
      issues.push({
        code: "YOUTUBE_VIEWS_REQUIRED",
        field: "youtubeViewCount",
        message: "Refresh the selected YouTube video's view count before publication.",
      });
    } else if (catalogue.youtubeViewsVerified !== true) {
      issues.push({
        code: "YOUTUBE_VIEWS_UNVERIFIED",
        field: "youtubeViewCount",
        message: "Refresh the selected YouTube video's views through the YouTube API before publication.",
      });
    } else if (
      catalogue.releaseYear
      && !meetsPopularityPublicationPolicy({
        releaseYear: catalogue.releaseYear,
        videoViews: catalogue.youtubeViewCount,
      })
    ) {
      const minimum = minimumVideoViewsForReleaseYear(catalogue.releaseYear);
      issues.push({
        code: "POPULARITY_THRESHOLD",
        field: "youtubeViewCount",
        message: "A " + catalogue.releaseYear + " release needs at least "
          + new Intl.NumberFormat("en-US").format(minimum)
          + " views on the selected YouTube video.",
      });
    }
  }

  return { valid: issues.length === 0, checkedAt: now.toISOString(), issues };
}
