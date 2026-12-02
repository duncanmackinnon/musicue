import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  assertHostedPrivateApplyEnvironment,
  hostedPrivateAssetId,
  hostedPrivateBlobStorageKey,
  hostedPrivateBlobPutOptions,
  hostedPrivateCandidateIsEligible,
  hostedPrivateSourceFingerprint,
  orderHostedPrivateCandidates,
  planHostedPrivateRevisionReconciliation,
  type HostedPrivateCandidate,
  type HostedPrivateManagedRevision,
} from "@/lib/catalog/private-library-hosting";
import { bulkPrivateLibraryDatabaseKeys } from "@/lib/catalog/private-library-seed";
import {
  PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
} from "@/lib/catalog/publication";

const sha = (character: string) => character.repeat(64);

const gameplayDefinition = {
  artifactFingerprint: sha("a"),
  catalogueApprovalFingerprint: sha("b"),
  scoring: {
    base: 1_000,
    extraStemPenalty: 125,
    wrongGuessPenalty: 50,
    defaultHintPenalty: 75,
    minimumSolvedScore: 100,
  },
  hints: [
    { position: 1, type: "TEXT", content: "Released in 2024.", penalty: 75 },
  ],
  assets: [
    {
      slot: 1,
      role: "drums",
      label: "Drums",
      bytes: 128,
      sha256: sha("c"),
      sampleRate: 44_100,
      frameCount: 1_058_400,
      durationMs: 24_000,
    },
    {
      slot: 2,
      role: "lead",
      label: "Lead",
      bytes: 256,
      sha256: sha("d"),
      sampleRate: 44_100,
      frameCount: 1_058_400,
      durationMs: 24_000,
    },
  ],
} as const;

function liveCandidate(input: {
  id: string;
  year: number;
  views: bigint;
  artist: string;
  title: string;
}): HostedPrivateCandidate {
  return {
    youtubeVideoId: input.id,
    youtube: {
      videoId: input.id,
      videoTitle: `${input.artist} - ${input.title}`,
      channelTitle: input.artist,
      viewCount: input.views,
      fetchedAt: new Date("2026-09-09T12:00:00.000Z"),
    },
    review: {
      decision: "APPROVED",
      song: {
        releaseYear: input.year,
        artist: input.artist,
        title: input.title,
      },
    },
  } as unknown as HostedPrivateCandidate;
}

describe("hosted private planning policy", () => {
  it("accepts only unresolved private/publication follow-ups", () => {
    const base = {
      youtubeVideoId: "testVideo01",
      artifactFingerprint: sha("a"),
      draftBundleEligible: false,
      publicPublicationReady: false as const,
      detail: null,
    };
    expect(hostedPrivateCandidateIsEligible({
      ...base,
      blockers: [
        "MISSING_AUDIO_REVIEW",
        "MISSING_RIGHTS_RECORD",
        "RIGHTS_NOT_PUBLIC",
        "LIVE_YOUTUBE_REFRESH_REQUIRED",
        "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
        "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
      ],
    })).toBe(true);
    for (const blocker of [
      "AUDIO_REJECTED",
      "STALE_CATALOGUE_EVIDENCE",
      "INVALID_RECREATION",
    ] as const) {
      expect(hostedPrivateCandidateIsEligible({
        ...base,
        blockers: [blocker],
      })).toBe(false);
    }
  });

  it("uses deterministic hash-only Blob and database identities", () => {
    const storageKey = hostedPrivateBlobStorageKey({
      artifactFingerprint: sha("a"),
      slot: 2,
      stemSha256: sha("b"),
    });
    expect(storageKey).toBe(`private/musicue-hosted-v1/${sha("a")}/02-${sha("b")}.wav`);
    expect(hostedPrivateAssetId(storageKey)).toMatch(/^asset-[a-f\d]{32}$/u);
    expect(hostedPrivateAssetId(storageKey)).toBe(hostedPrivateAssetId(storageKey));
    expect(storageKey).not.toMatch(/artist|song|testVideo01/iu);

    const fingerprint = hostedPrivateSourceFingerprint(gameplayDefinition);
    expect(fingerprint).toMatch(new RegExp(
      `^${PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX}${sha("b")}:[a-f\\d]{64}$`,
      "u",
    ));
    expect(fingerprint).toBe(hostedPrivateSourceFingerprint({
      ...gameplayDefinition,
      assets: [...gameplayDefinition.assets].reverse(),
    }));
  });

  it("uses one Blob PUT per workstation WAV instead of nested multipart uploads", () => {
    expect(hostedPrivateBlobPutOptions("explicit-static-token")).toMatchObject({
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      maximumSizeInBytes: 50 * 1024 * 1024,
      multipart: false,
      token: "explicit-static-token",
    });
  });

  it("changes revision identity when scoring, hints, or ordered audio changes", () => {
    const original = hostedPrivateSourceFingerprint(gameplayDefinition);
    expect(hostedPrivateSourceFingerprint({
      ...gameplayDefinition,
      scoring: { ...gameplayDefinition.scoring, wrongGuessPenalty: 51 },
    })).not.toBe(original);
    expect(hostedPrivateSourceFingerprint({
      ...gameplayDefinition,
      hints: [{ ...gameplayDefinition.hints[0], content: "A different hint." }],
    })).not.toBe(original);
    expect(hostedPrivateSourceFingerprint({
      ...gameplayDefinition,
      assets: gameplayDefinition.assets.map((asset) =>
        asset.slot === 2 ? { ...asset, sha256: sha("e") } : asset),
    })).not.toBe(original);
  });

  it("orders newest first, then live views, artist, and title", () => {
    const ordered = orderHostedPrivateCandidates([
      liveCandidate({ id: "ccccccccccc", year: 2024, views: BigInt(20), artist: "B", title: "A" }),
      liveCandidate({ id: "aaaaaaaaaaa", year: 2025, views: BigInt(10), artist: "Z", title: "Z" }),
      liveCandidate({ id: "bbbbbbbbbbb", year: 2024, views: BigInt(30), artist: "A", title: "B" }),
    ]);
    expect(ordered.map((candidate) => candidate.youtubeVideoId)).toEqual([
      "aaaaaaaaaaa",
      "bbbbbbbbbbb",
      "ccccccccccc",
    ]);
  });

  it("reconciles only this run's successful revisions and retires stale managed ones", () => {
    const managedRevision = (
      id: string,
      videoId: string,
    ): HostedPrivateManagedRevision => ({
      id,
      sourceFingerprint: `${PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX}${sha("b")}:${sha("a")}`,
      selectable: true,
      arrangementStatus: "PRIVATE",
      arrangementPublicKey: bulkPrivateLibraryDatabaseKeys(videoId).arrangementPublicKey,
      youtubeVideoId: videoId,
      rightsStatus: "INTERNAL_TESTING",
      releaseYear: videoId === "testVideo01" ? 2025 : 2024,
      normalizedArtist: `artist-${videoId}`,
      normalizedTitle: `title-${videoId}`,
      youtubeViewsVerified: true,
      youtubeViewCount: BigInt(10_000_000),
      stemCount: 4,
      allStemsArePlayableBlobs: true,
    });
    const current = managedRevision("revision-current", "testVideo01");
    const stale = managedRevision("revision-stale", "testVideo02");

    expect(planHostedPrivateRevisionReconciliation({
      eligibleRevisionIds: [current.id],
      authoritativeFullRun: true,
      candidates: [stale, current],
    })).toEqual({
      playableRevisionIds: [current.id],
      omittedManagedRevisionIds: [stale.id],
    });
    expect(planHostedPrivateRevisionReconciliation({
      eligibleRevisionIds: [current.id],
      retainedDailyRevisionIds: [stale.id],
      authoritativeFullRun: true,
      candidates: [stale, current],
    })).toEqual({ playableRevisionIds: [current.id, stale.id], omittedManagedRevisionIds: [] });
    expect(() => planHostedPrivateRevisionReconciliation({
      eligibleRevisionIds: [stale.id],
      authoritativeFullRun: true,
      candidates: [
        { ...stale, allStemsArePlayableBlobs: false },
        current,
      ],
    })).toThrow("not playable");

    expect(planHostedPrivateRevisionReconciliation({
      eligibleRevisionIds: [current.id],
      authoritativeFullRun: false,
      candidates: [stale, current],
    })).toEqual({
      playableRevisionIds: [current.id, stale.id],
      omittedManagedRevisionIds: [],
    });
  });
});

describe("hosted private apply environment", () => {
  it("requires the operator-only production boundary and explicit Blob token", () => {
    const valid = {
      NODE_ENV: "production",
      DATABASE_KIND: "postgresql",
      MEDIA_STORAGE: "blob",
      PRIVATE_LIBRARY_MODE: "false",
      PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "true",
      VERCEL: "1",
      VERCEL_ENV: "production",
      DATABASE_URL: "postgresql://user:pass@db.example.com/musicue?sslmode=require",
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_valid-token",
      YOUTUBE_API_KEY: `AIza${"a".repeat(35)}`,
    };
    expect(() => assertHostedPrivateApplyEnvironment(valid)).not.toThrow();
    expect(() => assertHostedPrivateApplyEnvironment({
      ...valid,
      PRIVATE_LIBRARY_MODE: "true",
    })).toThrow("PRIVATE_LIBRARY_MODE=false");
    expect(() => assertHostedPrivateApplyEnvironment({
      ...valid,
      BLOB_READ_WRITE_TOKEN: undefined,
    })).toThrow("BLOB_READ_WRITE_TOKEN");
    expect(() => assertHostedPrivateApplyEnvironment({
      ...valid,
      BLOB_READ_WRITE_TOKEN: undefined,
      VERCEL_OIDC_TOKEN: "short-lived-project-token",
      BLOB_STORE_ID: "store_musicue",
    })).not.toThrow();
    expect(() => assertHostedPrivateApplyEnvironment({
      ...valid,
      VERCEL_OIDC_TOKEN: "ambiguous-auth",
      BLOB_STORE_ID: "store_musicue",
    })).toThrow("remove OIDC");
  });
});
