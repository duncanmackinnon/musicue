import { describe, expect, it } from "vitest";

import type { PrivateLibraryInventory } from "@/lib/catalog/private-library-inventory";
import {
  bulkPrivateLibraryDatabaseKeys,
  bulkPrivateLibraryRevisionFingerprint,
  genericPrivateLibraryHints,
  isLegacyPrivateLibraryArrangement,
  planBulkPrivateLibrarySeed,
  privateLibraryIgnoreViewThresholdsEnabled,
} from "@/lib/catalog/private-library-seed";
import type { PrivateLibrarySeparationCheckpoint } from "@/lib/catalog/private-library-separation";
import {
  youtubeApprovalFingerprint,
  type ReviewedYouTubeCorpusFile,
} from "@/lib/catalog/youtube-corpus";
import type { PrivateLibraryYouTubeEvidence } from "@/lib/server/private-library-youtube-evidence";

const videoId = "dQw4w9WgXcQ";
const now = new Date("2026-08-11T12:00:00.000Z");
const source = {
  relativePath: `Artist - Song [${videoId}].mp3`,
  sha256: "a".repeat(64),
  bytes: 12_345,
  extension: ".mp3" as const,
  durationSeconds: 215.25,
  sampleRateHz: 48_000,
  channels: 2,
  excerptStartSeconds: 45,
};

function inventory(): PrivateLibraryInventory {
  return {
    schemaVersion: 1,
    sourceRoot: "var/source-audio/private",
    entries: [{ youtubeVideoId: videoId, source, status: "AWAITING_METADATA" }],
  };
}

function youtubeEvidence(): PrivateLibraryYouTubeEvidence {
  return {
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA",
    provider: "YOUTUBE_DATA_API_V3",
    generatedAt: "2026-08-10T12:00:00.000Z",
    inventorySha256: "b".repeat(64),
    sourceRoot: "var/source-audio/private",
    entries: [{
      youtubeVideoId: videoId,
      source,
      youtube: {
        videoId,
        videoTitle: "Artist - Song (Official Video)",
        channelTitle: "Artist",
        channelId: "channel-artist",
        viewCount: "100000000",
        publishedAt: "2019-05-01T00:00:00.000Z",
        duration: "PT3M35S",
        fetchedAt: "2026-08-10T12:00:00.000Z",
        publicAvailability: {
          privacyStatus: "public",
          embeddable: true,
          publicStatsViewable: true,
        },
      },
    }],
    missingVideoIds: [],
  };
}

function reviewed(): ReviewedYouTubeCorpusFile {
  const identity = {
    videoId,
    videoTitle: "Artist - Song (Official Video)",
    channelId: "channel-artist",
  };
  return {
    schemaVersion: 1,
    records: [{
      identity: {
        ...identity,
        approvalFingerprint: youtubeApprovalFingerprint(identity),
      },
      reviewedAt: "2026-08-10T15:00:00.000Z",
      decision: "APPROVED",
      associationConfirmed: true,
      song: {
        slug: "mutable-human-slug",
        title: "Song",
        artist: "Artist",
        releaseYear: 2019,
        releaseYearEvidenceUrl: "https://example.com/release",
        titleAliases: ["The Song"],
        artistAliases: ["Artist Alias"],
        genres: ["Pop"],
        difficulty: "MEDIUM",
      },
    }],
  };
}

function checkpoint(fingerprint = "c".repeat(64)): PrivateLibrarySeparationCheckpoint {
  const roles = ["drums", "bass", "other", "vocals"] as const;
  const instruments = ["Drums", "Bass", "Accompaniment", "Vocals"];
  return {
    schemaVersion: 1,
    youtubeVideoId: videoId,
    inputFingerprint: fingerprint,
    source,
    completedAt: "2026-08-10T18:00:00.000Z",
    arrangement: {
      slug: "youtube-0123456789abcdef01234567",
      durationSeconds: 24,
      commonMixGain: 1,
      limiterCeilingDbfs: -1,
      progressiveMixes: roles.map((_, index) => ({
        revealedStems: index + 1,
        peak: 0.5,
        peakDbfs: -6,
        rms: 0.2,
        rmsDbfs: -14,
      })),
      source: {
        fileName: source.relativePath,
        sha256: source.sha256,
        bytes: source.bytes,
        excerptStartSeconds: source.excerptStartSeconds,
        excerptDurationSeconds: 24,
      },
      separation: {
        engine: "demucs",
        version: "4.0.1",
        model: "htdemucs_ft",
        device: "cuda",
        segmentSeconds: 6,
        overlap: 0.25,
        shifts: 1,
        contextSeconds: 4,
        runtime: { torchVersion: "2.8", sampleRate: 44_100 },
      },
      reconstruction: { correlation: 0.99, relativeErrorDb: -30 },
      stems: roles.map((role, index) => ({
        slot: index + 1,
        role,
        instrument: instruments[index] ?? role,
        label: instruments[index] ?? role,
        fileName: `0${index + 1}-${role}.wav`,
        relativePath: `v2/youtube-id/hash/0${index + 1}-${role}.wav`,
        storageKey: `private/v2/youtube-id/hash/0${index + 1}-${role}.wav`,
        sha256: String(index + 1).repeat(64),
        bytes: 6_350_000,
        sampleRate: 44_100,
        channels: 2,
        bitsPerSample: 24,
        frameCount: 44_100 * 24,
        durationSeconds: 24,
        peakDbfs: -2,
        rmsDbfs: -15,
        dcOffset: 0,
        crestFactor: 4,
        stereoDifferenceRms: 0.1,
        waveformPeaks: [0.1, 0.2],
      })),
    },
  } as PrivateLibrarySeparationCheckpoint;
}

describe("bulk private-library seed planning", () => {
  it("selects only the exact current review/evidence/source/checkpoint intersection", () => {
    const plan = planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: youtubeEvidence(),
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    });

    expect(plan.exclusions).toEqual([]);
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]).toMatchObject({ youtubeVideoId: videoId });
  });

  it("excludes an approval whose selected catalogue evidence is no longer current", () => {
    const plan = planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: youtubeEvidence(),
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
      catalogueReviewIsCurrent: () => false,
    });

    expect(plan.tracks).toEqual([]);
    expect(plan.exclusions).toEqual([{
      youtubeVideoId: videoId,
      reason: "CATALOGUE_EVIDENCE_CHANGED",
    }]);
  });

  it("fails closed for changed identity, stale evidence, or insufficient views", () => {
    const changedIdentity = youtubeEvidence();
    changedIdentity.entries[0]!.youtube!.videoTitle = "A changed uploader title";
    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: changedIdentity,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    }).exclusions).toEqual([{ youtubeVideoId: videoId, reason: "YOUTUBE_IDENTITY_CHANGED" }]);

    const stale = youtubeEvidence();
    stale.entries[0]!.youtube!.fetchedAt = "2026-06-01T00:00:00.000Z";
    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: stale,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    }).exclusions[0]?.reason).toBe("YOUTUBE_EVIDENCE_STALE");

    const unpopular = youtubeEvidence();
    unpopular.entries[0]!.youtube!.viewCount = "9999999";
    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: unpopular,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    }).exclusions[0]?.reason).toBe("POPULARITY_THRESHOLD");
  });

  it("waives only the popularity floor when the local operator override is active", () => {
    const unpopular = youtubeEvidence();
    unpopular.entries[0]!.youtube!.viewCount = "1";
    const plan = planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: unpopular,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
      ignoreViewThresholds: true,
    });

    expect(plan.exclusions).toEqual([]);
    expect(plan.tracks).toHaveLength(1);

    unpopular.entries[0]!.youtube!.publicAvailability.privacyStatus = "private";
    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: unpopular,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
      ignoreViewThresholds: true,
    }).exclusions[0]?.reason).toBe("YOUTUBE_NOT_PUBLIC");
  });

  it("activates the override only inside the strict private local boundary", () => {
    const safe = {
      PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS: "true",
      PRIVATE_LIBRARY_MODE: "true",
      DATABASE_KIND: "sqlite",
      MEDIA_STORAGE: "filesystem",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    };
    expect(privateLibraryIgnoreViewThresholdsEnabled(safe)).toBe(true);
    expect(privateLibraryIgnoreViewThresholdsEnabled({ ...safe, PRIVATE_LIBRARY_MODE: "false" }))
      .toBe(false);
    expect(privateLibraryIgnoreViewThresholdsEnabled({ ...safe, DATABASE_KIND: "postgresql" }))
      .toBe(false);
    expect(privateLibraryIgnoreViewThresholdsEnabled({ ...safe, VERCEL: "1" })).toBe(false);
    expect(privateLibraryIgnoreViewThresholdsEnabled({ ...safe, NODE_ENV: "production" }))
      .toBe(false);
    expect(privateLibraryIgnoreViewThresholdsEnabled({
      ...safe,
      NEXT_PUBLIC_APP_URL: "https://musicue.example",
    })).toBe(false);
  });

  it("rejects source drift and ambiguous current checkpoints", () => {
    const changedSource = youtubeEvidence();
    changedSource.entries[0]!.source = { ...source, sha256: "f".repeat(64) };
    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: changedSource,
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    }).exclusions[0]?.reason).toBe("YOUTUBE_SOURCE_MISMATCH");

    expect(planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: youtubeEvidence(),
      reviewed: reviewed(),
      validCheckpoints: [checkpoint("c".repeat(64)), checkpoint("d".repeat(64))],
      now,
    }).exclusions[0]?.reason).toBe("AMBIGUOUS_VALID_CHECKPOINT");
  });

  it("derives database ownership keys from video ID rather than reviewed text", () => {
    const before = bulkPrivateLibraryDatabaseKeys(videoId);
    const review = reviewed();
    if (review.records[0]?.decision === "APPROVED") {
      review.records[0].song.title = "A completely renamed song";
      review.records[0].song.slug = "another-human-slug";
    }
    expect(bulkPrivateLibraryDatabaseKeys(videoId)).toEqual(before);
    expect(before.songSlug).toMatch(/^youtube-[a-f\d]{24}$/u);
    expect(before.arrangementPublicKey).toMatch(/^private-youtube-[a-f\d]{24}$/u);
  });

  it("versions the full gameplay snapshot, not only the separated audio", () => {
    const plan = planBulkPrivateLibrarySeed({
      inventory: inventory(),
      youtubeEvidence: youtubeEvidence(),
      reviewed: reviewed(),
      validCheckpoints: [checkpoint()],
      now,
    });
    const track = plan.tracks[0];
    if (!track) throw new Error("fixture");
    const before = bulkPrivateLibraryRevisionFingerprint(track);
    const changed = structuredClone(track);
    changed.review.song.titleAliases.push("A corrected answer");
    expect(bulkPrivateLibraryRevisionFingerprint(changed)).not.toBe(before);
    expect(before).toMatch(/^[a-f\d]{64}$/u);
  });

  it("generates only deterministic facts from reviewed canonical metadata", () => {
    const review = reviewed().records[0];
    if (!review || review.decision !== "APPROVED") throw new Error("fixture");
    expect(genericPrivateLibraryHints(review.song)).toEqual([
      expect.objectContaining({ content: "The song was released in the 2010s." }),
      expect.objectContaining({ content: "The title contains 1 word." }),
      expect.objectContaining({ content: "The artist name starts with “A”." }),
    ]);
  });
});

describe("legacy private-library ownership detection", () => {
  it("requires both an exact legacy key and exclusively v1 private assets", () => {
    expect(isLegacyPrivateLibraryArrangement({
      publicKey: "private-blinding-lights",
      stemStorageKeys: ["private/v1/blinding-lights/01.wav"],
    })).toBe(true);
    expect(isLegacyPrivateLibraryArrangement({
      publicKey: "private-blinding-lights",
      stemStorageKeys: ["private/v2/blinding-lights/01.wav"],
    })).toBe(false);
    expect(isLegacyPrivateLibraryArrangement({
      publicKey: "somebody-elses-arrangement",
      stemStorageKeys: ["private/v1/blinding-lights/01.wav"],
    })).toBe(false);
  });
});
