import { describe, expect, it } from "vitest";

import {
  privateLibrarySeparatedArrangementSchema,
  privateLibrarySeparationInputFingerprint,
  privateLibraryTechnicalSlug,
} from "@/lib/catalog/private-library-separation";

const settings = {
  generatorVersion: 2,
  durationSeconds: 24,
  sampleRate: 44_100,
  model: "htdemucs_ft",
  device: "auto",
  segmentSeconds: 6,
  overlap: 0.25,
  shifts: 1,
  contextSeconds: 4,
  roles: ["drums", "bass", "other", "vocals"],
} as const;

describe("private-library separation identity", () => {
  it("derives a stable path key without exposing mutable display metadata", () => {
    expect(privateLibraryTechnicalSlug("dQw4w9WgXcQ"))
      .toMatch(/^youtube-[a-f\d]{24}$/u);
    expect(privateLibraryTechnicalSlug("dQw4w9WgXcQ"))
      .toBe(privateLibraryTechnicalSlug("dQw4w9WgXcQ"));
    expect(privateLibraryTechnicalSlug("M7lc1UVf-VE"))
      .not.toBe(privateLibraryTechnicalSlug("dQw4w9WgXcQ"));
  });

  it("invalidates checkpoints when any material separation input changes", () => {
    const base = privateLibrarySeparationInputFingerprint({
      youtubeVideoId: "dQw4w9WgXcQ",
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 42,
      settings,
    });
    expect(base).toMatch(/^[a-f\d]{64}$/u);
    expect(privateLibrarySeparationInputFingerprint({
      youtubeVideoId: "dQw4w9WgXcQ",
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 42 + 1 / 44_100,
      settings,
    })).not.toBe(base);
    expect(privateLibrarySeparationInputFingerprint({
      youtubeVideoId: "dQw4w9WgXcQ",
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 42,
      settings: { ...settings, model: "another-model" },
    })).not.toBe(base);
  });

  it("accepts two to four contiguous layers in canonical role order", () => {
    const roles = ["bass", "other", "vocals"] as const;
    const arrangement = {
      slug: "youtube-0123456789abcdef01234567",
      durationSeconds: 24,
      commonMixGain: 0.75,
      limiterCeilingDbfs: -1.5,
      progressiveMixes: roles.map((_, index) => ({
        revealedStems: index + 1,
        peak: 0.5,
        peakDbfs: -6,
        rms: 0.2,
        rmsDbfs: -14,
      })),
      source: {
        fileName: "source.mp3",
        sha256: "b".repeat(64),
        bytes: 100,
        excerptStartSeconds: 20,
        excerptDurationSeconds: 24,
      },
      separation: {
        engine: "test",
        version: "1",
        model: "fixture",
        device: "cpu",
        segmentSeconds: 6,
        overlap: 0.25,
        shifts: 0,
        contextSeconds: 4,
        runtime: { torchVersion: null, sampleRate: 44_100 },
      },
      reconstruction: { correlation: 0.99, relativeErrorDb: -40 },
      stems: roles.map((role, index) => ({
        slot: index + 1,
        role,
        instrument: role,
        label: `${role} layer`,
        fileName: `${index + 1}-${role}.wav`,
        relativePath: `v2/fixture/${index + 1}-${role}.wav`,
        storageKey: `private/v2/fixture/${index + 1}-${role}.wav`,
        sha256: String(index + 1).repeat(64),
        bytes: 1_000,
        sampleRate: 44_100,
        channels: 2,
        bitsPerSample: 24,
        frameCount: 44_100 * 24,
        durationSeconds: 24,
        peakDbfs: -1,
        rmsDbfs: -12,
        dcOffset: 0,
        crestFactor: 2,
        stereoDifferenceRms: 0.1,
        waveformPeaks: [0.5],
      })),
    };

    expect(privateLibrarySeparatedArrangementSchema.safeParse(arrangement).success).toBe(true);
    expect(privateLibrarySeparatedArrangementSchema.safeParse({
      ...arrangement,
      stems: [arrangement.stems[1], arrangement.stems[0]].map((stem, index) => ({
        ...stem,
        slot: index + 1,
      })),
      progressiveMixes: arrangement.progressiveMixes.slice(0, 2),
    }).success).toBe(false);
  });
});
