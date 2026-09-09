import { productConfig } from "@/config/product";
import {
  meetsPopularityPublicationPolicy,
  minimumVideoViewsForReleaseYear,
} from "@/lib/catalog/popularity-policy";
import { allowsDemoPopularityBypass } from "@/lib/catalog/youtube-provenance";
import type { PublishIssue, PublishValidationReport } from "@/types/game";

export type RightsStatus =
  | "ORIGINAL"
  | "PUBLIC_DOMAIN"
  | "LICENSED"
  | "INTERNAL_TESTING"
  | "RIGHTS_UNKNOWN";

export type StemForValidation = {
  revealOrder: number;
  processingStatus: "PENDING" | "PROCESSING" | "READY" | "FAILED";
  durationMs: number;
  sampleRate: number;
  timelineOffsetMs: number;
};

export type ArrangementForValidation = {
  title: string;
  artistName: string;
  releaseYear: number | null;
  youtubeVideoId: string | null;
  youtubeViewCount: number | bigint | null;
  youtubeViewsVerified: boolean;
  demo?: boolean;
  acceptedAnswers: string[];
  stems: StemForValidation[];
  trimStartMs: number;
  trimEndMs: number;
  synchronizationConfirmed: boolean;
  rights: {
    status: RightsStatus;
    ownerOrLicensor?: string | null;
    evidenceUrl?: string | null;
    jurisdiction?: string | null;
    rationale?: string | null;
    expiresAt?: string | null;
  };
};

function issue(code: string, message: string, field?: string): PublishIssue {
  return { code, message, field };
}

export function validateArrangementForPublish(
  arrangement: ArrangementForValidation,
  now = new Date(),
): PublishValidationReport {
  const issues: PublishIssue[] = [];

  if (!arrangement.title.trim()) {
    issues.push(issue("SONG_TITLE_REQUIRED", "Song title is required.", "title"));
  }
  if (!arrangement.artistName.trim()) {
    issues.push(issue("ARTIST_REQUIRED", "Artist is required.", "artistName"));
  }
  if (!arrangement.acceptedAnswers.some((answer) => answer.trim())) {
    issues.push(
      issue(
        "ANSWER_REQUIRED",
        "At least one accepted answer is required.",
        "acceptedAnswers",
      ),
    );
  }
  if (!allowsDemoPopularityBypass(arrangement.demo)) {
    if (!arrangement.releaseYear) {
      issues.push(issue("RELEASE_YEAR_REQUIRED", "A release year is required for the popularity gate.", "releaseYear"));
    }
    if (!arrangement.youtubeVideoId?.trim()) {
      issues.push(issue("OFFICIAL_VIDEO_REQUIRED", "Select the YouTube source video whose views should be counted.", "youtubeVideoId"));
    }
    if (arrangement.youtubeViewCount === null) {
      issues.push(issue("YOUTUBE_VIEWS_REQUIRED", "Refresh the selected video's views before publication.", "youtubeViewCount"));
    } else if (!arrangement.youtubeViewsVerified) {
      issues.push(issue(
        "YOUTUBE_VIEWS_UNVERIFIED",
        "Refresh the selected video's views through the YouTube API before publication.",
        "youtubeViewCount",
      ));
    } else if (
      arrangement.releaseYear
      && !meetsPopularityPublicationPolicy({
        releaseYear: arrangement.releaseYear,
        videoViews: arrangement.youtubeViewCount,
      })
    ) {
      const minimum = minimumVideoViewsForReleaseYear(arrangement.releaseYear);
      issues.push(issue(
        "POPULARITY_THRESHOLD",
        "This release needs at least " + new Intl.NumberFormat("en-US").format(minimum) + " views on the selected YouTube video.",
        "youtubeViewCount",
      ));
    }
  }

  if (
    arrangement.stems.length < productConfig.limits.minStems ||
    arrangement.stems.length > productConfig.limits.maxStems
  ) {
    issues.push(
      issue(
        "STEM_COUNT",
        `Published arrangements need ${productConfig.limits.minStems}–${productConfig.limits.maxStems} stems.`,
        "stems",
      ),
    );
  }

  if (arrangement.stems.some((stem) => stem.processingStatus !== "READY")) {
    issues.push(
      issue("STEM_NOT_READY", "Every stem must finish validation.", "stems"),
    );
  }

  const orders = arrangement.stems
    .map((stem) => stem.revealOrder)
    .sort((a, b) => a - b);
  if (orders.some((order, index) => order !== index + 1)) {
    issues.push(
      issue(
        "REVEAL_ORDER",
        "Stem reveal order must be unique and contiguous from one.",
        "stems",
      ),
    );
  }

  const sampleRates = new Set(arrangement.stems.map((stem) => stem.sampleRate));
  if (sampleRates.size > 1) {
    issues.push(
      issue("SAMPLE_RATE_MISMATCH", "All stems must share a sample rate.", "stems"),
    );
  }

  const durations = arrangement.stems.map((stem) => stem.durationMs);
  if (
    durations.length > 0 &&
    Math.max(...durations) - Math.min(...durations) >
      productConfig.limits.stemDurationToleranceMs
  ) {
    issues.push(
      issue(
        "DURATION_MISMATCH",
        `Stem durations must be within ${productConfig.limits.stemDurationToleranceMs} ms.`,
        "stems",
      ),
    );
  }

  if (arrangement.stems.some((stem) => stem.timelineOffsetMs !== 0)) {
    issues.push(
      issue(
        "TIMELINE_OFFSET",
        "Every stem must begin at timeline zero.",
        "stems",
      ),
    );
  }

  const shortestDuration = durations.length ? Math.min(...durations) : 0;
  if (
    arrangement.trimStartMs < 0 ||
    arrangement.trimEndMs <= arrangement.trimStartMs ||
    arrangement.trimEndMs > shortestDuration
  ) {
    issues.push(
      issue(
        "INVALID_TRIM",
        "The shared trim range must fit inside every stem.",
        "trimEndMs",
      ),
    );
  }

  if (!arrangement.synchronizationConfirmed) {
    issues.push(
      issue(
        "SYNC_CONFIRMATION_REQUIRED",
        "Preview the combined arrangement and confirm synchronization.",
        "synchronizationConfirmed",
      ),
    );
  }

  const { rights } = arrangement;
  if (rights.status === "RIGHTS_UNKNOWN" || rights.status === "INTERNAL_TESTING") {
    issues.push(
      issue(
        "RIGHTS_BLOCK_PUBLICATION",
        "Unknown and internal-testing content cannot be published.",
        "rights.status",
      ),
    );
  }
  if (rights.status === "ORIGINAL" && !rights.ownerOrLicensor?.trim()) {
    issues.push(
      issue("RIGHTS_OWNER_REQUIRED", "Record the original work owner.", "rights"),
    );
  }
  if (
    rights.status === "PUBLIC_DOMAIN" &&
    (!rights.jurisdiction?.trim() ||
      !rights.evidenceUrl?.trim() ||
      !rights.rationale?.trim())
  ) {
    issues.push(
      issue(
        "PUBLIC_DOMAIN_EVIDENCE_REQUIRED",
        "Public-domain content needs a jurisdiction, source, and rationale.",
        "rights",
      ),
    );
  }
  if (
    rights.status === "LICENSED" &&
    (!rights.ownerOrLicensor?.trim() || !rights.evidenceUrl?.trim())
  ) {
    issues.push(
      issue(
        "LICENSE_EVIDENCE_REQUIRED",
        "Licensed content needs a licensor and evidence reference.",
        "rights",
      ),
    );
  }
  if (
    rights.status === "LICENSED" &&
    rights.expiresAt &&
    new Date(rights.expiresAt).getTime() <= now.getTime()
  ) {
    issues.push(
      issue("LICENSE_EXPIRED", "The recorded license has expired.", "rights.expiresAt"),
    );
  }

  return {
    valid: issues.length === 0,
    checkedAt: now.toISOString(),
    issues,
  };
}
