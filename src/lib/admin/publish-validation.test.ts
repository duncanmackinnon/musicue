import { describe, expect, it } from "vitest";
import {
  type ArrangementForValidation,
  validateArrangementForPublish,
} from "./publish-validation";

const validArrangement: ArrangementForValidation = {
  title: "Ode to Joy",
  artistName: "Ludwig van Beethoven",
  releaseYear: 2001,
  youtubeVideoId: "dQw4w9WgXcQ",
  youtubeViewCount: 10_000_000,
  youtubeViewsVerified: true,
  acceptedAnswers: ["Ode to Joy"],
  stems: [1, 2, 3, 4].map((revealOrder) => ({
    revealOrder,
    processingStatus: "READY",
    durationMs: 24_000,
    sampleRate: 44_100,
    timelineOffsetMs: 0,
  })),
  trimStartMs: 0,
  trimEndMs: 24_000,
  synchronizationConfirmed: true,
  rights: {
    status: "PUBLIC_DOMAIN",
    jurisdiction: "Canada and United States",
    evidenceUrl: "https://imslp.org/",
    rationale: "Composition predates modern copyright terms; recording is new.",
  },
};

describe("validateArrangementForPublish", () => {
  it("accepts a complete public-domain arrangement", () => {
    expect(validateArrangementForPublish(validArrangement).valid).toBe(true);
  });

  it("blocks unknown rights", () => {
    const report = validateArrangementForPublish({
      ...validArrangement,
      rights: { status: "RIGHTS_UNKNOWN" },
    });
    expect(report.issues.map((item) => item.code)).toContain(
      "RIGHTS_BLOCK_PUBLICATION",
    );
  });

  it("blocks unpopular catalogue entries according to release era", () => {
    const report = validateArrangementForPublish({
      ...validArrangement,
      releaseYear: 1969,
      youtubeViewCount: 499_999_999,
    });
    expect(report.issues.map((item) => item.code)).toContain("POPULARITY_THRESHOLD");
  });

  it("does not accept a database view count without API provenance", () => {
    const report = validateArrangementForPublish({
      ...validArrangement,
      youtubeViewsVerified: false,
    });
    expect(report.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "YOUTUBE_VIEWS_UNVERIFIED" }),
    ]));
  });

  it("catches drift and non-contiguous reveals", () => {
    const report = validateArrangementForPublish({
      ...validArrangement,
      stems: [
        validArrangement.stems[0],
        {
          ...validArrangement.stems[1],
          revealOrder: 4,
          durationMs: 24_200,
          sampleRate: 48_000,
        },
      ],
    });
    expect(report.issues.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        "REVEAL_ORDER",
        "SAMPLE_RATE_MISMATCH",
        "DURATION_MISMATCH",
      ]),
    );
  });
});
