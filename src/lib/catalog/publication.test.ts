import { afterEach, describe, expect, it, vi } from "vitest";
import {
  productionDraftSourceFingerprint,
  rightsPermitPublicAccess,
  validatePublication,
} from "@/lib/catalog/publication";

const stems = [1, 2, 3, 4].map((slot) => ({
  slot,
  bytes: 1024,
  sampleRate: 44_100,
  durationMs: 24_000,
  checksumSha256: `${slot}`.repeat(64),
}));
const catalogue = {
  releaseYear: 1998,
  youtubeVideoId: "dQw4w9WgXcQ",
  youtubeViewCount: 50_000_000,
  youtubeViewsVerified: true,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("validatePublication", () => {
  it("allows evidenced public-domain arrangements", () => {
    expect(validatePublication({
      stems,
      syncConfirmedAt: new Date(),
      catalogue,
      rights: {
        status: "PUBLIC_DOMAIN",
        sourceUrl: "https://example.test/source",
        jurisdiction: "US",
        arranger: "MusiCue",
        rationale: "Composition term has expired.",
      },
    }).valid).toBe(true);
  });

  it.each(["RIGHTS_UNKNOWN", "INTERNAL_TESTING"])("blocks %s rights", (status) => {
    const report = validatePublication({ stems, syncConfirmedAt: new Date(), catalogue, rights: { status } });
    expect(report.valid).toBe(false);
    expect(report.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: "RIGHTS_BLOCKED" })]));
  });

  it("detects non-contiguous, oversized, unsynchronized stems", () => {
    const report = validatePublication({
      stems: [{ ...stems[0]!, slot: 2, bytes: 51 * 1024 * 1024 }],
      catalogue,
      rights: { status: "ORIGINAL", creatorOwner: "Composer" },
    });
    expect(report.valid).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "STEM_COUNT", "STEM_ORDER", "STEM_SIZE", "SYNC_CONFIRMATION",
    ]));
  });

  it("requires one valid shared trim range", () => {
    const report = validatePublication({
      stems: stems.map((stem, index) => ({
        ...stem,
        trimStartMs: index === 0 ? 0 : 100,
        trimEndMs: 25_000,
      })),
      syncConfirmedAt: new Date(),
      catalogue,
      rights: { status: "ORIGINAL", creatorOwner: "Composer" },
    });

    expect(report.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["TRIM_MISMATCH", "INVALID_TRIM"]),
    );
  });

  it("allows licensed content only during its recorded term", () => {
    const now = new Date("2026-08-05T12:00:00.000Z");
    const rights = {
      status: "LICENSED",
      licensor: "Fixture licensor",
      evidence: "Signed fixture licence",
      validFrom: new Date("2026-08-05T00:00:00.000Z"),
      validUntil: new Date("2026-08-06T00:00:00.000Z"),
    };
    expect(rightsPermitPublicAccess(rights, now)).toBe(true);
    expect(rightsPermitPublicAccess(rights, new Date("2026-08-06T00:00:00.000Z"))).toBe(false);
    expect(validatePublication({ stems, syncConfirmedAt: now, catalogue, rights: { ...rights, validFrom: new Date("2026-08-06T00:00:00.000Z") }, now }).valid).toBe(false);
  });

  it("blocks catalogue entries below their age-adjusted view threshold", () => {
    const report = validatePublication({
      stems,
      syncConfirmedAt: new Date(),
      catalogue: { ...catalogue, releaseYear: 1975, youtubeViewCount: 100_000_000 },
      rights: { status: "ORIGINAL", creatorOwner: "Composer" },
    });

    expect(report.valid).toBe(false);
    expect(report.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "POPULARITY_THRESHOLD", field: "youtubeViewCount" }),
    ]));
  });

  it("blocks an unverified database view count", () => {
    const report = validatePublication({
      stems,
      syncConfirmedAt: new Date(),
      catalogue: { ...catalogue, youtubeViewsVerified: false },
      rights: { status: "ORIGINAL", creatorOwner: "Composer" },
    });

    expect(report.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "YOUTUBE_VIEWS_UNVERIFIED" }),
    ]));
  });

  it("retains the toolchain publication hold on imported production drafts", () => {
    const sourceFingerprint = productionDraftSourceFingerprint({
      artifactFingerprint: "a".repeat(64),
      catalogueApprovalFingerprint: "b".repeat(64),
    });
    const report = validatePublication({
      stems,
      syncConfirmedAt: new Date(),
      catalogue,
      rights: { status: "ORIGINAL", creatorOwner: "Composer" },
      sourceFingerprint,
    });

    expect(report.valid).toBe(false);
    expect(report.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "TOOLCHAIN_LICENSE_REVIEW_REQUIRED" }),
    ]));
    expect(productionDraftSourceFingerprint({
      artifactFingerprint: "a".repeat(64),
      catalogueApprovalFingerprint: "c".repeat(64),
    })).not.toBe(sourceFingerprint);
  });

  it("bypasses popularity only for flagged demo fixtures in an enabled test environment", () => {
    const fixtureInput = {
      stems,
      syncConfirmedAt: new Date(),
      catalogue: { demo: true },
      rights: { status: "ORIGINAL", creatorOwner: "Fixture composer" },
    } as const;

    expect(validatePublication(fixtureInput).issues.map((issue) => issue.code)).toContain(
      "RELEASE_YEAR_REQUIRED",
    );
    vi.stubEnv("ALLOW_DEMO_CATALOGUE", "true");
    expect(validatePublication(fixtureInput).valid).toBe(true);
    expect(validatePublication({
      ...fixtureInput,
      catalogue: { demo: false },
    }).issues.map((issue) => issue.code)).toContain("RELEASE_YEAR_REQUIRED");
  });
});
