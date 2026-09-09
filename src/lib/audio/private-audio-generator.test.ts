import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  PRIVATE_AUDIO_BITS_PER_SAMPLE,
  PRIVATE_AUDIO_CHANNELS,
  PRIVATE_AUDIO_GENERATOR,
  PRIVATE_AUDIO_GENERATOR_VERSION,
  PRIVATE_AUDIO_LIMITER_CEILING_DBFS,
  PRIVATE_AUDIO_SAMPLE_RATE,
  SEPARATION_ROLES,
  type AudioToolchain,
  type SeparationRole,
  type StemSeparator,
  type StereoSignal,
  analyzeProgressiveMixes,
  calculateReconstructionQuality,
  createStereoWaveformPeaks,
  encodeStereoPcm24Wav,
  generatePrivateAudioLibrary,
  parsePcmWavHeader,
} from "../../../scripts/lib/private-audio-generator";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

const signalForRole = (
  role: SeparationRole,
  frameCount: number,
  scale = 1,
): StereoSignal => {
  const roleIndex = SEPARATION_ROLES.indexOf(role);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  const frequency = 90 + roleIndex * 73;
  const amplitude = (0.025 + roleIndex * 0.0075) * scale;
  for (let frame = 0; frame < frameCount; frame += 1) {
    const phase = (Math.PI * 2 * frequency * frame) / PRIVATE_AUDIO_SAMPLE_RATE;
    left[frame] = Math.sin(phase) * amplitude;
    right[frame] = Math.sin(phase + 0.03 * roleIndex) * amplitude;
  }
  return { left, right };
};

const sumSignals = (signals: readonly StereoSignal[]): StereoSignal => {
  const frameCount = signals[0].left.length;
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  for (const signal of signals) {
    for (let frame = 0; frame < frameCount; frame += 1) {
      left[frame] += signal.left[frame];
      right[frame] += signal.right[frame];
    }
  }
  return { left, right };
};

const fakePipeline = (options: {
  scale?: number;
  silentRole?: SeparationRole;
  silentRoles?: readonly SeparationRole[];
  roleScales?: Partial<Record<SeparationRole, number>>;
} = {}) => {
  const silentRoles = new Set([
    ...(options.silentRole ? [options.silentRole] : []),
    ...(options.silentRoles ?? []),
  ]);
  const rolePaths = new Map<string, SeparationRole>();
  const audioTools: AudioToolchain = {
    probeDuration: async () => 40,
    extractExcerpt: async ({ destinationPath }) => {
      await writeFile(destinationPath, "fixture excerpt");
    },
    decodeStereoFloat: async ({ filePath, durationSeconds }) => {
      const frameCount = Math.round(durationSeconds * PRIVATE_AUDIO_SAMPLE_RATE);
      const role = rolePaths.get(filePath);
      if (role) {
        if (silentRoles.has(role)) {
          return {
            left: new Float32Array(frameCount),
            right: new Float32Array(frameCount),
          };
        }
        return signalForRole(
          role,
          frameCount,
          (options.scale ?? 1) * (options.roleScales?.[role] ?? 1),
        );
      }
      return sumSignals(
        SEPARATION_ROLES.map((candidate) =>
          silentRoles.has(candidate)
            ? {
                left: new Float32Array(frameCount),
                right: new Float32Array(frameCount),
              }
            : signalForRole(
                candidate,
                frameCount,
                (options.scale ?? 1) * (options.roleScales?.[candidate] ?? 1),
              ),
        ),
      );
    },
  };
  const separator: StemSeparator = async ({ workDirectory }) => {
    const entries = await Promise.all(
      SEPARATION_ROLES.map(async (role) => {
        const filePath = path.join(workDirectory, `${role}.wav`);
        await writeFile(filePath, role);
        rolePaths.set(filePath, role);
        return [role, filePath] as const;
      }),
    );
    return {
      stems: Object.fromEntries(entries) as Record<SeparationRole, string>,
      metadata: {
        engine: "test",
        version: "1",
        model: "deterministic-fixture",
        device: "cpu",
        segmentSeconds: 1,
        overlap: 0.25,
        shifts: 0,
        contextSeconds: 4,
        runtime: {
          torchVersion: null,
          sampleRate: PRIVATE_AUDIO_SAMPLE_RATE,
        },
      },
    };
  };
  return { audioTools, separator };
};

const createSourceRoot = async () => {
  const sourceRoot = await mkdtemp(path.join(tmpdir(), "musicue-source-audio-"));
  temporaryDirectories.push(sourceRoot);
  await writeFile(path.join(sourceRoot, "bad-guy.wav"), "operator supplied source");
  return sourceRoot;
};

describe("private source-separation pipeline", () => {
  it("bounds waveform metadata to the encoded PCM range without hiding invalid samples", () => {
    const clipped = {
      left: Float32Array.from([0.25, 1.125, -1.5, 0.5]),
      right: Float32Array.from([-0.75, 0.5, 0.25, -2]),
    };

    expect(createStereoWaveformPeaks(clipped, 2)).toEqual([1, 1]);

    const invalid = {
      left: Float32Array.from([0.25, Number.NaN]),
      right: Float32Array.from([0.5, 0.75]),
    };
    expect(() => createStereoWaveformPeaks(invalid, 1)).toThrow(
      /Non-finite audio sample at frame 1/iu,
    );
  });

  it("requires a local recording and never falls back to guessed MIDI", async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "musicue-empty-source-"));
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(sourceRoot, outputRoot);
    const { audioTools, separator } = fakePipeline();

    await expect(
      generatePrivateAudioLibrary(outputRoot, {
        sourceRoot,
        durationSeconds: 1,
        slugs: ["bad-guy"],
        audioTools,
        separator,
      }),
    ).rejects.toThrow(/Missing source recording.*No synthesized fallback/iu);
    await expect(readFile(path.join(outputRoot, "manifest.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes four aligned source-derived stems and a truthful manifest", async () => {
    const sourceRoot = await createSourceRoot();
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(outputRoot);
    const { audioTools, separator } = fakePipeline();

    const manifest = await generatePrivateAudioLibrary(outputRoot, {
      sourceRoot,
      durationSeconds: 1,
      slugs: ["bad-guy"],
      audioTools,
      separator,
    });
    const serialized = JSON.stringify(manifest);
    const arrangement = manifest.arrangements[0];

    expect(manifest).toMatchObject({
      generator: PRIVATE_AUDIO_GENERATOR,
      generatorVersion: PRIVATE_AUDIO_GENERATOR_VERSION,
      provenance: {
        sourceAudioUsed: true,
        separatedSourceAudio: true,
      },
    });
    expect(serialized).not.toContain(sourceRoot);
    expect(serialized).not.toContain("arrangement.mid");
    expect(arrangement.stems.map((stem) => stem.role)).toEqual(SEPARATION_ROLES);
    expect(arrangement.stems.map((stem) => stem.instrument)).toEqual([
      "Drums",
      "Bass",
      "Accompaniment",
      "Vocals",
    ]);
    expect(arrangement.reconstruction.correlation).toBeGreaterThan(0.999);
    expect(arrangement.commonMixGain).toBeGreaterThan(0);
    expect(arrangement.commonMixGain).toBeLessThanOrEqual(1);
    expect(
      arrangement.progressiveMixes.every(
        (mix) => mix.peakDbfs <= PRIVATE_AUDIO_LIMITER_CEILING_DBFS + 0.01,
      ),
    ).toBe(true);

    for (const stem of arrangement.stems) {
      const filePath = path.join(outputRoot, stem.relativePath);
      const bytes = await readFile(filePath);
      expect(stem.relativePath).toMatch(
        /^v2\/bad-guy\/[a-f\d]{16}\/0[1-4]-.+\.wav$/u,
      );
      expect((await stat(filePath)).size).toBe(stem.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(stem.sha256);
      expect(parsePcmWavHeader(bytes)).toMatchObject({
        audioFormat: 1,
        sampleRate: PRIVATE_AUDIO_SAMPLE_RATE,
        channels: PRIVATE_AUDIO_CHANNELS,
        bitsPerSample: PRIVATE_AUDIO_BITS_PER_SAMPLE,
        frameCount: PRIVATE_AUDIO_SAMPLE_RATE,
        durationSeconds: 1,
      });
      expect(bytes).toHaveLength(44 + PRIVATE_AUDIO_SAMPLE_RATE * 6);
      expect(stem.waveformPeaks).toHaveLength(120);
      expect(stem.rmsDbfs).toBeGreaterThan(-70);
    }
  });

  it("drops a genuinely silent role and renumbers the remaining truthful layers", async () => {
    const sourceRoot = await createSourceRoot();
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(outputRoot);
    const { audioTools, separator } = fakePipeline({ silentRole: "drums" });

    const manifest = await generatePrivateAudioLibrary(outputRoot, {
      sourceRoot,
      durationSeconds: 1,
      slugs: ["bad-guy"],
      audioTools,
      separator,
    });

    expect(manifest.arrangements[0].stems).toMatchObject([
      { slot: 1, role: "bass", instrument: "Bass" },
      { slot: 2, role: "other", instrument: "Accompaniment" },
      { slot: 3, role: "vocals", instrument: "Vocals" },
    ]);
    expect(manifest.arrangements[0].progressiveMixes.map((mix) => mix.revealedStems))
      .toEqual([1, 2, 3]);
  });

  it("drops finite Demucs residue more than 30 dB below the strongest useful role", async () => {
    const sourceRoot = await createSourceRoot();
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(outputRoot);
    const { audioTools, separator } = fakePipeline({
      // Finite and above the legacy -70 dBFS floor, but roughly 34 dB below
      // the strongest role. It must not become an empty paid reveal.
      roleScales: { drums: 0.025 },
    });

    const manifest = await generatePrivateAudioLibrary(outputRoot, {
      sourceRoot,
      durationSeconds: 1,
      slugs: ["bad-guy"],
      audioTools,
      separator,
    });

    expect(manifest.arrangements[0].stems.map((stem) => stem.role)).toEqual([
      "bass",
      "other",
      "vocals",
    ]);
    expect(manifest.arrangements[0].meaningfulRolePolicy).toMatchObject({
      version: 2,
      absoluteMinimumRmsDbfs: -70,
      maximumBelowStrongestRmsDb: 30,
      includedRoles: ["bass", "other", "vocals"],
    });
  });

  it("fails closed when separation leaves fewer than two meaningful roles", async () => {
    const sourceRoot = await createSourceRoot();
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(outputRoot);
    const { audioTools, separator } = fakePipeline({
      silentRoles: ["drums", "bass", "vocals"],
    });

    await expect(generatePrivateAudioLibrary(outputRoot, {
      sourceRoot,
      durationSeconds: 1,
      slugs: ["bad-guy"],
      audioTools,
      separator,
    })).rejects.toThrow(/only 1 meaningful separated layer; at least 2 are required/iu);
  });

  it("does not overwrite an immutable fingerprint with different bytes", async () => {
    const sourceRoot = await createSourceRoot();
    const outputRoot = await mkdtemp(path.join(tmpdir(), "musicue-private-output-"));
    temporaryDirectories.push(outputRoot);
    const first = fakePipeline({ scale: 1 });
    const second = fakePipeline({ scale: 1.1 });

    await generatePrivateAudioLibrary(outputRoot, {
      sourceRoot,
      durationSeconds: 1,
      slugs: ["bad-guy"],
      ...first,
    });
    await expect(
      generatePrivateAudioLibrary(outputRoot, {
        sourceRoot,
        durationSeconds: 1,
        slugs: ["bad-guy"],
        ...second,
      }),
    ).rejects.toThrow(/Refusing to overwrite immutable private audio asset/iu);
  });
});

describe("source-derived PCM validation", () => {
  it("encodes an exact canonical stereo 24-bit timeline", () => {
    const signal = signalForRole("bass", PRIVATE_AUDIO_SAMPLE_RATE);
    const wav = encodeStereoPcm24Wav(signal);
    expect(wav).toHaveLength(44 + PRIVATE_AUDIO_SAMPLE_RATE * 6);
    expect(parsePcmWavHeader(wav)).toMatchObject({
      riff: "RIFF",
      wave: "WAVE",
      audioFormat: 1,
      channels: 2,
      sampleRate: 44_100,
      bitsPerSample: 24,
      frameCount: 44_100,
    });
  });

  it("detects timing disagreement instead of accepting unrelated stems", () => {
    const stems = SEPARATION_ROLES.map((role) => signalForRole(role, 2048));
    const source = sumSignals(stems);
    const aligned = calculateReconstructionQuality(source, stems);
    const shifted = stems.map((stem) => ({
      left: Float32Array.from(stem.left, (_, index) => stem.left[(index + 137) % stem.left.length]),
      right: Float32Array.from(stem.right, (_, index) => stem.right[(index + 137) % stem.right.length]),
    }));

    expect(aligned.correlation).toBeGreaterThan(0.999);
    expect(calculateReconstructionQuality(source, shifted).correlation).toBeLessThan(0.85);
    expect(analyzeProgressiveMixes(stems)).toHaveLength(4);
  });
});
