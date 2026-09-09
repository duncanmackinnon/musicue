import { describe, expect, it } from "vitest";

import {
  adaptPrivateLibrarySeparationCheckpointV1,
  privateLibraryAudioCheckpointV2Schema,
  privateLibraryAudioOutputFingerprint,
  toPrivateLibrarySeparationCheckpointV1,
  type PrivateLibraryAudioCheckpointV2,
  type PrivateLibraryRenderedArrangement,
} from "@/lib/catalog/private-library-audio";
import type { PrivateLibrarySeparationCheckpoint } from "@/lib/catalog/private-library-separation";

const videoId = "dQw4w9WgXcQ";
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

function renderedArrangement(
  roles: readonly string[] = ["drums", "bass", "other", "vocals"],
): PrivateLibraryRenderedArrangement {
  return {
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
      fileName: `Artist - Song [${videoId}].mp3`,
      sha256: source.sha256,
      bytes: source.bytes,
      excerptStartSeconds: source.excerptStartSeconds,
      excerptDurationSeconds: 24,
    },
    stems: roles.map((role, index) => {
      const fileName = `${String(index + 1).padStart(2, "0")}-${role}.wav`;
      const relativePath = `v3/youtube-0123456789abcdef01234567/output/${fileName}`;
      return {
        slot: index + 1,
        role,
        instrument: role,
        label: `${role} layer`,
        fileName,
        relativePath,
        storageKey: `private/${relativePath}`,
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
      };
    }),
  };
}

function legacyCheckpoint(): PrivateLibrarySeparationCheckpoint {
  const arrangement = renderedArrangement();
  return {
    schemaVersion: 1,
    youtubeVideoId: videoId,
    inputFingerprint: "c".repeat(64),
    source,
    completedAt: "2026-08-11T18:00:00.000Z",
    arrangement: {
      ...arrangement,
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
      meaningfulRolePolicy: {
        version: 2,
        absoluteMinimumRmsDbfs: -70,
        maximumBelowStrongestRmsDb: 30,
        strongestRmsDbfs: -15,
        includedRoles: ["drums", "bass", "other", "vocals"],
      },
    },
  } as PrivateLibrarySeparationCheckpoint;
}

function symbolicCheckpoint(): PrivateLibraryAudioCheckpointV2 {
  const arrangement = renderedArrangement([
    "rhythm",
    "bass",
    "harmony",
    "melody",
    "voice",
  ]);
  return {
    schemaVersion: 2,
    pipelineKind: "SYMBOLIC_RECREATION",
    youtubeVideoId: videoId,
    inputFingerprint: "b".repeat(64),
    outputFingerprint: privateLibraryAudioOutputFingerprint(arrangement),
    source,
    completedAt: "2026-08-11T19:00:00.000Z",
    arrangement,
    symbolicRecreation: {
      transcription: {
        id: "provider-neutral-transcriber",
        version: "1.0.0",
        model: "model-1",
        settingsFingerprint: "d".repeat(64),
      },
      symbolicArtifact: {
        format: "STANDARD_MIDI_FILE_TYPE_1",
        sha256: "e".repeat(64),
        bytes: 42_000,
        trackCount: 5,
        noteCount: 800,
      },
      renderer: {
        engine: "offline-renderer",
        version: "2.0.0",
        instrumentLibrary: "operator-library",
        instrumentLibraryFingerprint: "f".repeat(64),
        settingsFingerprint: "1".repeat(64),
      },
      evaluation: {
        evaluator: "fidelity-suite",
        version: "1.0.0",
        timingAlignment: 0.96,
        pitchAgreement: 0.94,
        harmonicAgreement: 0.95,
      },
    },
  };
}

describe("provider-neutral private-library audio checkpoints", () => {
  it("losslessly round-trips an existing schema-v1 separation checkpoint", () => {
    const legacy = legacyCheckpoint();
    legacy.arrangement.stems[0]!.instrument = " Drums ";
    legacy.arrangement.stems[0]!.label = " Separated drums and percussion ";
    const adapted = adaptPrivateLibrarySeparationCheckpointV1(legacy);

    expect(adapted).toMatchObject({
      schemaVersion: 2,
      pipelineKind: "SOURCE_SEPARATION",
      inputFingerprint: legacy.inputFingerprint,
      sourceSeparation: { adaptedFromSchemaVersion: 1 },
    });
    expect(toPrivateLibrarySeparationCheckpointV1(adapted)).toEqual(legacy);
  });

  it("accepts a strict source-separation or symbolic-recreation v2 contract", () => {
    const sourceCheckpoint = adaptPrivateLibrarySeparationCheckpointV1(legacyCheckpoint());
    expect(privateLibraryAudioCheckpointV2Schema.safeParse(sourceCheckpoint).success).toBe(true);
    expect(privateLibraryAudioCheckpointV2Schema.safeParse(symbolicCheckpoint()).success).toBe(true);

    expect(privateLibraryAudioCheckpointV2Schema.safeParse({
      ...symbolicCheckpoint(),
      unexpected: true,
    }).success).toBe(false);
  });

  it("binds output fingerprints to all immutable rendered arrangement metadata", () => {
    const checkpoint = symbolicCheckpoint();
    const changed = structuredClone(checkpoint);
    changed.arrangement.stems[0]!.sha256 = "9".repeat(64);

    expect(privateLibraryAudioCheckpointV2Schema.safeParse(changed).success).toBe(false);
    expect(privateLibraryAudioOutputFingerprint(changed.arrangement))
      .not.toBe(checkpoint.outputFingerprint);
  });

  it.each([
    ["path traversal", (checkpoint: PrivateLibraryAudioCheckpointV2) => {
      checkpoint.arrangement.stems[0]!.relativePath = "v3/pilot/../01-rhythm.wav";
      checkpoint.arrangement.stems[0]!.storageKey = "private/v3/pilot/../01-rhythm.wav";
    }],
    ["storage mismatch", (checkpoint: PrivateLibraryAudioCheckpointV2) => {
      checkpoint.arrangement.stems[0]!.storageKey = "private/another/output.wav";
    }],
    ["non-contiguous slots", (checkpoint: PrivateLibraryAudioCheckpointV2) => {
      checkpoint.arrangement.stems[1]!.slot = 3;
    }],
    ["duplicate output keys", (checkpoint: PrivateLibraryAudioCheckpointV2) => {
      checkpoint.arrangement.stems[1]!.storageKey = checkpoint.arrangement.stems[0]!.storageKey;
      checkpoint.arrangement.stems[1]!.relativePath = checkpoint.arrangement.stems[0]!.relativePath;
      checkpoint.arrangement.stems[1]!.fileName = checkpoint.arrangement.stems[0]!.fileName;
    }],
  ])("rejects unsafe rendered output: %s", (_label, mutate) => {
    const checkpoint = structuredClone(symbolicCheckpoint());
    mutate(checkpoint);

    expect(privateLibraryAudioCheckpointV2Schema.safeParse(checkpoint).success).toBe(false);
  });

  it("rejects an arrangement rebound to different source bytes or excerpt", () => {
    const changedBytes = structuredClone(symbolicCheckpoint());
    changedBytes.arrangement.source.sha256 = "2".repeat(64);
    changedBytes.outputFingerprint = privateLibraryAudioOutputFingerprint(changedBytes.arrangement);
    expect(privateLibraryAudioCheckpointV2Schema.safeParse(changedBytes).success).toBe(false);

    const changedExcerpt = structuredClone(symbolicCheckpoint());
    changedExcerpt.arrangement.source.excerptStartSeconds += 1 / 44_100;
    changedExcerpt.outputFingerprint = privateLibraryAudioOutputFingerprint(changedExcerpt.arrangement);
    expect(privateLibraryAudioCheckpointV2Schema.safeParse(changedExcerpt).success).toBe(false);
  });

  it("does not convert symbolic recreation evidence into the legacy separation format", () => {
    expect(() => toPrivateLibrarySeparationCheckpointV1(symbolicCheckpoint()))
      .toThrow("Only source-separation checkpoints");
  });
});
