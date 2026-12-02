import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  buildMultipassRunnerInvocation,
  buildSymbolicRenderInvocation,
  parseSymbolicMultipassArguments,
  runSymbolicMultipass,
  symbolicMultipassInputFingerprint,
  type SymbolicMultipassSettings,
} from "@/lib/catalog/private-library-symbolic-multipass";
import type { ProcessInvocation } from "@/lib/catalog/private-library-symbolic-pilot";

const VIDEO_ID = "dQw4w9WgXcQ";
const SOURCE = Buffer.from("private source fixture");

function pcm24Wav(): Buffer {
  const frames = 44_100 * 24;
  const dataBytes = frames * 2 * 3;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44_100, 24);
  wav.writeUInt32LE(44_100 * 6, 28);
  wav.writeUInt16LE(6, 32);
  wav.writeUInt16LE(24, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  wav[44] = 1;
  return wav;
}

function multitrackMidi(): Buffer {
  const header = Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 3, 1, 0xe0,
  ]);
  const trackPayload = Buffer.from([0, 0xff, 0x2f, 0]);
  const track = Buffer.concat([
    Buffer.from("MTrk", "ascii"), Buffer.from([0, 0, 0, 4]), trackPayload,
  ]);
  return Buffer.concat([header, track, track, track]);
}

async function fixtureProject() {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-multipass-node-"));
  const sourceSha = createHash("sha256").update(SOURCE).digest("hex");
  const source = {
    relativePath: `track [${VIDEO_ID}].mp3`,
    sha256: sourceSha,
    bytes: SOURCE.length,
    extension: ".mp3",
    durationSeconds: 100,
    sampleRateHz: 44_100,
    channels: 2,
    excerptStartSeconds: 35,
  } as const;
  await mkdir(path.join(root, "sources"), { recursive: true });
  await writeFile(path.join(root, "sources", source.relativePath), SOURCE);
  await writeFile(path.join(root, "inventory.json"), JSON.stringify({
    schemaVersion: 1,
    sourceRoot: "sources",
    entries: [{ youtubeVideoId: VIDEO_ID, source, status: "AWAITING_METADATA" }],
  }));

  const wav = pcm24Wav();
  const wavSha = createHash("sha256").update(wav).digest("hex");
  const mediaPaths = [
    "private/v2/test/fixture/01-drums.wav",
    "private/v2/test/fixture/02-bass.wav",
  ];
  for (const relativePath of mediaPaths) {
    const filePath = path.join(root, "media", ...relativePath.split("/"));
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, wav);
  }
  const stems = [
    { role: "drums", instrument: "Drums", label: "Drums" },
    { role: "bass", instrument: "Bass", label: "Bass" },
  ].map((stem, index) => ({
    slot: index + 1,
    ...stem,
    fileName: path.posix.basename(mediaPaths[index]!),
    relativePath: mediaPaths[index]!.replace(/^private\//u, ""),
    storageKey: mediaPaths[index],
    sha256: wavSha,
    bytes: wav.length,
    sampleRate: 44_100,
    channels: 2,
    bitsPerSample: 24,
    frameCount: 44_100 * 24,
    durationSeconds: 24,
    peakDbfs: -12,
    rmsDbfs: -18,
    dcOffset: 0,
    crestFactor: 2,
    stereoDifferenceRms: 0,
    waveformPeaks: [0.1],
  }));
  const checkpoint = {
    schemaVersion: 1,
    youtubeVideoId: VIDEO_ID,
    inputFingerprint: "b".repeat(64),
    source,
    completedAt: "2026-09-08T12:00:00.000Z",
    arrangement: {
      slug: "youtube-test",
      durationSeconds: 24,
      commonMixGain: 1,
      limiterCeilingDbfs: -1.5,
      progressiveMixes: [
        { revealedStems: 1, peak: 0.1, peakDbfs: -20, rms: 0.01, rmsDbfs: -40 },
        { revealedStems: 2, peak: 0.2, peakDbfs: -14, rms: 0.02, rmsDbfs: -34 },
      ],
      source: {
        fileName: source.relativePath,
        sha256: source.sha256,
        bytes: source.bytes,
        excerptStartSeconds: source.excerptStartSeconds,
        excerptDurationSeconds: 24,
      },
      separation: {
        engine: "test",
        version: "1",
        model: "fixture",
        device: "cpu",
        segmentSeconds: 6,
        overlap: 0.25,
        shifts: 1,
        contextSeconds: 4,
        runtime: { torchVersion: null, sampleRate: 44_100 },
      },
      reconstruction: { correlation: 1, relativeErrorDb: -100 },
      meaningfulRolePolicy: {
        version: 2,
        absoluteMinimumRmsDbfs: -70,
        maximumBelowStrongestRmsDb: 30,
        strongestRmsDbfs: -18,
        includedRoles: ["drums", "bass"],
      },
      stems,
    },
  };
  const identity = createHash("sha256").update(VIDEO_ID).digest("hex").slice(0, 24);
  const checkpointDirectory = path.join(root, "checkpoints", identity);
  await mkdir(checkpointDirectory, { recursive: true });
  await writeFile(path.join(checkpointDirectory, "checkpoint.json"), JSON.stringify(checkpoint));
  return { root, source, wav, wavSha, stems };
}

const SETTINGS: SymbolicMultipassSettings = {
  pipelineVersion: 1,
  durationSeconds: 24,
  sampleRateHz: 44_100,
  model: "small",
  device: "cuda",
  dtype: "float32",
  beamSize: 4,
  cfgCoef: 1,
};

describe("source-assisted symbolic recreation", () => {
  it("parses bounded deterministic settings and fingerprints all material inputs", () => {
    expect(parseSymbolicMultipassArguments([
      "--", "--video-id", VIDEO_ID, "--model", "medium", "--dtype", "float16",
      "--beam-size", "3",
    ])).toMatchObject({
      videoId: VIDEO_ID,
      settings: { model: "medium", dtype: "float16", beamSize: 3 },
    });
    expect(() => parseSymbolicMultipassArguments([
      "--video-id", VIDEO_ID, "--beam-size", "0",
    ])).toThrow();
    const base = symbolicMultipassInputFingerprint({
      videoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      checkpointFingerprint: "b".repeat(64),
      stemHashes: ["c".repeat(64), "d".repeat(64)],
      settings: SETTINGS,
    });
    expect(symbolicMultipassInputFingerprint({
      videoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      checkpointFingerprint: "b".repeat(64),
      stemHashes: ["c".repeat(64), "e".repeat(64)],
      settings: SETTINGS,
    })).not.toBe(base);
  });

  it("builds one pinned runner call and a separate source-free render call", () => {
    const projectRoot = path.resolve("fixture-project");
    const runner = buildMultipassRunnerInvocation({
      projectRoot,
      outputPath: "output",
      stems: [{ role: "drums", path: "drums.wav" }, { role: "bass", path: "bass.wav" }],
      settings: SETTINGS,
      runnerCommand: "fake-runner",
    });
    expect(runner).toEqual({
      command: "fake-runner",
      args: [
        "output", "--stem", "drums=drums.wav", "--stem", "bass=bass.wav",
        "--model", "small", "--device", "cuda", "--dtype", "float32",
        "--beam-size", "4", "--cfg-coef", "1",
      ],
      cwd: projectRoot,
    });
    expect(buildSymbolicRenderInvocation({
      projectRoot,
      midiPath: "input.mid",
      outputPath: "rendered",
      rendererCommand: "fake-renderer",
    })).toEqual({
      command: "fake-renderer",
      args: ["input.mid", "rendered"],
      cwd: projectRoot,
    });
  });

  it("atomically creates, verifies, renders, and resumes without promotion", async () => {
    const fixture = await fixtureProject();
    const midi = multitrackMidi();
    const midiSha = createHash("sha256").update(midi).digest("hex");
    const invocations: ProcessInvocation[] = [];
    const runProcess = vi.fn(async (invocation: ProcessInvocation) => {
      invocations.push(invocation);
      if (invocation.command === "fake-runner") {
        const output = invocation.args[0]!;
        await mkdir(output, { recursive: true });
        await writeFile(path.join(output, "transcription.mid"), midi);
        const inputs = fixture.stems.map((stem, index) => ({
          source_role: stem.role,
          output_role: stem.role,
          path: path.join(fixture.root, "media", ...stem.storageKey.split("/")),
          bytes: fixture.wav.length,
          sha256: fixture.wavSha,
          instruments: index === 0 ? ["drums"] : ["electric_bass"],
          note_count: 2,
          decoded_instruments: index === 0 ? ["drums"] : ["electric_bass"],
        }));
        await writeFile(path.join(output, "receipt.json"), JSON.stringify({
          schema_version: 1,
          strategy: "SOURCE_ASSISTED_MULTIPASS",
          status: "complete",
          created_at: "2026-09-08T12:01:00.000Z",
          inputs,
          tempo_reference_role: "drums",
          decoding: {
            beam_size: 4,
            cfg_coef: 1,
            batch_size: 1,
            prelude_forcing: true,
            sampling: false,
            dtype: "float32",
            tempo_detection: "best-effort",
            velocity_profile: "stem-rms-percentile-v1",
          },
          model: {
            family: "MuScriptor",
            variant: "small",
            repository: "MuScriptor/muscriptor-small",
            license: "CC-BY-NC-4.0",
            weights_sha256: "a".repeat(64),
          },
          device: {
            requested: "cuda",
            resolved: "cuda:0",
            name: "Fixture GPU",
            cuda_available: true,
            cuda_runtime: "12.8",
          },
          tools: {
            runner: "0.1.0",
            python: "3.12.0",
            muscriptor: "0.3.0",
            torch: "2.11.0",
            huggingface_hub: "1.27.0",
          },
          output: {
            path: "transcription.mid",
            bytes: midi.length,
            sha256: midiSha,
            midi_format: 1,
            track_count: 3,
            note_count: 4,
          },
        }));
      } else {
        const renderDirectory = invocation.args[1]!;
        await mkdir(renderDirectory, { recursive: true });
        for (const name of ["01-drums.wav", "02-bass.wav"]) {
          await writeFile(path.join(renderDirectory, name), fixture.wav);
        }
        await writeFile(path.join(renderDirectory, "render-receipt.json"), JSON.stringify({
          schema_version: 1,
          status: "complete",
          created_at: "2026-09-08T12:02:00.000Z",
          input: {
            path: path.resolve(invocation.args[0]!),
            bytes: midi.length,
            sha256: midiSha,
            midi_format: 1,
            track_count: 3,
            ticks_per_beat: 480,
          },
          renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
          fluidsynth: { path: "C:\\fixture\\fluidsynth.exe", version: "2.6.0", sha256: "b".repeat(64) },
          soundfont: { path: "C:\\fixture\\soundfont.sf2", name: "fixture", sha256: "c".repeat(64) },
          audio: {
            sample_rate: 44_100,
            channels: 2,
            bits_per_sample: 24,
            duration_seconds: 24,
            frames: 44_100 * 24,
            base_synth_gain: 0.2,
            shared_gain: 1,
            target_peak: 0.95,
          },
          classification: {
            role_order: ["drums", "bass"],
            tracks: [
              { index: 1, name: "Drums", note_count: 2, channels: [9], programs: [0], candidates: ["drums"], assigned_role: "drums", evidence: ["fixture"] },
              { index: 2, name: "Bass", note_count: 2, channels: [0], programs: [33], candidates: ["bass"], assigned_role: "bass", evidence: ["fixture"] },
            ],
          },
          outputs: ["drums", "bass"].map((role, index) => ({
            ordinal: index + 1,
            role,
            label: role,
            path: `${String(index + 1).padStart(2, "0")}-${role}.wav`,
            bytes: fixture.wav.length,
            sha256: fixture.wavSha,
            frames: 44_100 * 24,
            peak: 0.1,
            rms: 0.01,
          })),
        }));
      }
      return { stdout: "", stderr: "" };
    });
    const options = {
      help: false,
      videoId: VIDEO_ID,
      inventoryPath: "inventory.json",
      checkpointRoot: "checkpoints",
      mediaRoot: "media",
      outputRoot: "recreations",
      settings: SETTINGS,
      runnerCommand: "fake-runner",
      rendererCommand: "fake-renderer",
      projectRoot: fixture.root,
    };

    await expect(runSymbolicMultipass(options, { runProcess })).resolves.toMatchObject({
      status: "created",
      manifest: { review: { required: true, promoted: false } },
    });
    expect(invocations.map((invocation) => invocation.command))
      .toEqual(["fake-runner", "fake-renderer"]);
    expect((await readdir(path.join(fixture.root, "recreations", VIDEO_ID))).sort())
      .toEqual(["orchestration.json", "receipt.json", "rendered", "transcription.mid"]);
    await expect(runSymbolicMultipass(options, { runProcess })).resolves.toMatchObject({
      status: "resumed",
    });
    expect(runProcess).toHaveBeenCalledTimes(2);
  });
});
