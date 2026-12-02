import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  parseApprovedAuditionArguments,
  prepareApprovedSymbolicAuditions,
} from "@/lib/catalog/private-library-approved-audition";
import {
  approveMidiClassificationReview,
  findMidiClassificationReviews,
  midiClassificationReceiptSchema,
  midiClassificationSubjectSha256,
} from "@/lib/catalog/private-library-midi-classification-review";
import {
  buildHybridRunnerInvocation,
  hybridRunnerReceiptSchema,
  parseSymbolicRecreationArguments,
  runSymbolicRecreation,
  symbolicRecreationInputFingerprint,
  symbolicRecreationManifestSchema,
  verifyExistingSymbolicRecreation,
} from "@/lib/catalog/private-library-symbolic-recreation";
import type { ProcessInvocation } from "@/lib/catalog/private-library-symbolic-pilot";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";

const VIDEO_ID = "dQw4w9WgXcQ";
const SOURCE = Buffer.from("strict private source fixture");
const ROLES = ["drums", "bass", "other", "vocals"] as const;
const OUTPUT_ROLES = ["drums", "bass", "accompaniment", "lead"] as const;
const DEFAULT_INSTRUMENTS = {
  drums: ["drums"],
  bass: ["acoustic_bass", "electric_bass"],
  other: [
    "acoustic_piano", "electric_piano", "chromatic_percussion", "organ",
    "acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar",
    "violin", "viola", "cello", "orchestral_harp", "timpani",
    "string_ensemble", "synth_strings", "orchestra_hit", "trumpet",
    "trombone", "tuba", "french_horn", "brass_section",
    "soprano_and_alto_sax", "tenor_sax", "baritone_sax", "oboe",
    "english_horn", "bassoon", "clarinet", "flutes", "synth_pad",
  ],
  vocals: ["voice"],
} as const;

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

function multitrackMidi(trackCount = 5): Buffer {
  const header = Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1,
    (trackCount >> 8) & 0xff, trackCount & 0xff, 1, 0xe0,
  ]);
  const track = Buffer.from([
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
  ]);
  return Buffer.concat([header, ...Array.from({ length: trackCount }, () => track)]);
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;
let fixture: Fixture;

async function createFixture() {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-recreation-node-"));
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
  const fileNames = ["01-drums.wav", "02-bass.wav", "03-accompaniment.wav", "04-vocals.wav"];
  const storageKeys = fileNames.map((name) => `private/v2/test/fixture/${name}`);
  for (const storageKey of storageKeys) {
    const filePath = path.join(root, "media", ...storageKey.split("/"));
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, wav);
  }
  const stems = ROLES.map((role, index) => ({
    slot: index + 1,
    role,
    instrument: role === "other" ? "Accompaniment" : role,
    label: role,
    fileName: fileNames[index],
    relativePath: storageKeys[index]!.replace(/^private\//u, ""),
    storageKey: storageKeys[index],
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
      progressiveMixes: ROLES.map((_, index) => ({
        revealedStems: index + 1,
        peak: 0.1,
        peakDbfs: -20,
        rms: 0.01,
        rmsDbfs: -40,
      })),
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
        includedRoles: [...ROLES],
      },
      stems,
    },
  };
  const identity = createHash("sha256").update(VIDEO_ID).digest("hex").slice(0, 24);
  const checkpointDirectory = path.join(root, "checkpoints", identity);
  await mkdir(checkpointDirectory, { recursive: true });
  await writeFile(path.join(checkpointDirectory, "checkpoint.json"), JSON.stringify(checkpoint));
  return { root, source, stems, wav, wavSha };
}

function hybridSettings() {
  return parseSymbolicRecreationArguments(["--video-id", VIDEO_ID]).settings;
}

function options(outputRoot: string, profile: "hybrid" | "small" = "hybrid") {
  const parsed = parseSymbolicRecreationArguments([
    "--video-id", VIDEO_ID,
    "--profile", profile,
    "--inventory", "inventory.json",
    "--checkpoint-root", "checkpoints",
    "--media-root", "media",
    "--output-root", outputRoot,
    "--hybrid-runner-command", "fake-hybrid",
    "--small-runner-command", "fake-small",
    "--renderer-command", "fake-renderer",
  ]);
  return { ...parsed, projectRoot: fixture.root };
}

async function snapshotFixtureOutside(root: string, ignoredTopLevel: string): Promise<string[]> {
  const records: string[] = [];
  async function visit(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      const relative = path.relative(root, entryPath).split(path.sep).join("/");
      if (relative === ignoredTopLevel || relative.startsWith(`${ignoredTopLevel}/`)) continue;
      if (entry.isDirectory()) {
        records.push(`directory:${relative}`);
        await visit(entryPath);
      } else if (entry.isFile()) {
        const payload = await readFileBuffer(entryPath);
        records.push(
          `file:${relative}:${payload.byteLength}:${createHash("sha256").update(payload).digest("hex")}`,
        );
      } else {
        records.push(`other:${relative}`);
      }
    }
  }
  await visit(root);
  return records.sort();
}

function receiptInputs() {
  return ROLES.map((role, index) => ({
    source_role: role,
    output_role: OUTPUT_ROLES[index],
    path: path.join(fixture.root, "media", ...fixture.stems[index]!.storageKey.split("/")),
    bytes: fixture.wav.length,
    sha256: fixture.wavSha,
  }));
}

function modelReceipt(variant: "small" | "medium", dtype: "float32" | "float16") {
  return {
    family: "MuScriptor",
    variant,
    repository: `MuScriptor/muscriptor-${variant}`,
    license: "CC-BY-NC-4.0",
    weights_sha256: variant === "small" ? "a".repeat(64) : "c".repeat(64),
    dtype,
    beam_size: 4,
    cfg_coef: 1,
    device: {
      requested: "cuda",
      resolved: "cuda:0",
      name: "Fixture GPU",
      cuda_available: true,
      cuda_runtime: "12.8",
    },
  };
}

function hybridReceipt(midi: Buffer) {
  const pass = (
    stage: "baseline" | "refinement",
    role: typeof ROLES[number],
    instruments: readonly string[],
    decoded: string[],
    inferredFamilies: string[],
    selected: boolean,
  ) => ({
    id: `${stage}:${role}`,
    stage,
    source_role: role,
    model_key: stage,
    instruments: [...instruments],
    decoded_instruments: decoded,
    decoded_note_count: 2,
    event_sha256: createHash("sha256").update(`${stage}:${role}`).digest("hex"),
    inferred_families: inferredFamilies,
    derived_from_pass_id: stage === "refinement" ? `baseline:${role}` : null,
    selected_note_count: selected ? 2 : null,
  });
  return {
    schema_version: 2,
    strategy: "SOURCE_ASSISTED_HYBRID",
    status: "complete",
    created_at: "2026-09-08T12:01:00Z",
    inputs: receiptInputs(),
    family_policy: "small-decoded-family-v1",
    refinement_plan: [
      {
        source_role: "drums",
        decision: "REFINE_MEDIUM",
        reason: "fixed-drums-family",
        inferred_families: ["drums"],
        refinement_instruments: ["drums"],
        derived_from_pass_id: "baseline:drums",
      },
      {
        source_role: "other",
        decision: "REFINE_MEDIUM",
        reason: "single-small-family",
        inferred_families: ["guitar"],
        refinement_instruments: [
          "acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar",
        ],
        derived_from_pass_id: "baseline:other",
      },
    ],
    tempo_reference: {
      source_role: "drums",
      pass_id: "baseline:drums",
      detection: "best-effort",
    },
    decoding: {
      batch_size: 1,
      prelude_forcing: true,
      sampling: false,
      tempo_detection: "best-effort",
      velocity_profile: "stem-rms-percentile-v1",
    },
    models: {
      baseline: modelReceipt("small", "float32"),
      refinement: modelReceipt("medium", "float16"),
    },
    passes: [
      pass("baseline", "drums", DEFAULT_INSTRUMENTS.drums, ["drums"], [], false),
      pass("baseline", "bass", DEFAULT_INSTRUMENTS.bass, ["electric_bass"], [], true),
      pass("baseline", "other", DEFAULT_INSTRUMENTS.other, ["acoustic_guitar"], [], false),
      pass("baseline", "vocals", DEFAULT_INSTRUMENTS.vocals, ["voice"], [], true),
      pass("refinement", "drums", ["drums"], ["drums"], ["drums"], true),
      pass("refinement", "other", [
        "acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar",
      ], ["distorted_electric_guitar"], ["guitar"], true),
    ],
    selection: ROLES.map((role) => ({
      source_role: role,
      pass_id: role === "drums" || role === "other"
        ? `refinement:${role}`
        : `baseline:${role}`,
    })),
    tools: {
      runner: "0.1.0",
      python: "3.12.0",
      muscriptor: "0.3.0",
      torch: "2.11.0+cu128",
      huggingface_hub: "1.27.0",
    },
    output: {
      path: "transcription.mid",
      bytes: midi.length,
      sha256: createHash("sha256").update(midi).digest("hex"),
      midi_format: 1,
      track_count: 5,
      note_count: 8,
    },
  };
}

function hybridRescueReceipt(midi: Buffer): Record<string, unknown> {
  const healthy = hybridReceipt(midi);
  const passes: Array<Record<string, unknown>> = healthy.passes.map((item) => ({
    ...item,
    decoded_instruments: [...item.decoded_instruments],
    inferred_families: [...item.inferred_families],
    instruments: [...item.instruments],
  }));
  const bassBaseline = passes.find((item) => item.id === "baseline:bass");
  if (!bassBaseline) throw new Error("Missing fixture bass baseline.");
  bassBaseline.decoded_instruments = [];
  bassBaseline.decoded_note_count = 0;
  bassBaseline.event_sha256 = createHash("sha256").update("[]").digest("hex");
  bassBaseline.selected_note_count = null;
  passes.push({
    id: "rescue:bass",
    stage: "rescue",
    source_role: "bass",
    model_key: "refinement",
    instruments: [...DEFAULT_INSTRUMENTS.bass],
    decoded_instruments: ["electric_bass"],
    decoded_note_count: 2,
    event_sha256: createHash("sha256").update("rescue:bass").digest("hex"),
    inferred_families: [],
    derived_from_pass_id: "baseline:bass",
    selected_note_count: 2,
  });
  return {
    ...healthy,
    schema_version: 3,
    rescue_plan: [{
      source_role: "bass",
      decision: "RESCUE_MEDIUM",
      reason: "empty-small-baseline",
      rescue_instruments: [...DEFAULT_INSTRUMENTS.bass],
      derived_from_pass_id: "baseline:bass",
      pass_id: "rescue:bass",
    }],
    passes,
    selection: healthy.selection.map((item) => item.source_role === "bass"
      ? { source_role: "bass", pass_id: "rescue:bass" }
      : item),
  };
}

function hybridPercussionRescueReceipt(midi: Buffer): Record<string, unknown> {
  const healthy = structuredClone(hybridReceipt(midi));
  const hybridEventSha = createHash("sha256").update("percussion:drums").digest("hex");
  const passes: Array<Record<string, unknown>> = healthy.passes
    .filter((item) => item.id !== "refinement:drums")
    .map((item) => ({ ...item }));
  const drumsBaseline = passes.find((item) => item.id === "baseline:drums");
  if (!drumsBaseline) throw new Error("Missing fixture drums baseline.");
  drumsBaseline.decoded_instruments = [];
  drumsBaseline.decoded_note_count = 0;
  drumsBaseline.event_sha256 = createHash("sha256").update("[]").digest("hex");
  passes.push({
    id: "rescue:drums",
    stage: "rescue",
    source_role: "drums",
    model_key: "refinement",
    instruments: ["drums"],
    decoded_instruments: [],
    decoded_note_count: 0,
    event_sha256: createHash("sha256").update("medium-empty-drums").digest("hex"),
    inferred_families: [],
    derived_from_pass_id: "baseline:drums",
    selected_note_count: null,
  });
  passes.push({
    id: "percussion_rescue:drums",
    stage: "percussion_rescue",
    source_role: "drums",
    model_key: "percussion_rescue",
    instruments: ["drums"],
    decoded_instruments: ["drums"],
    decoded_note_count: 2,
    event_sha256: hybridEventSha,
    inferred_families: [],
    derived_from_pass_id: "rescue:drums",
    selected_note_count: 2,
  });
  return {
    ...healthy,
    schema_version: 4,
    rescue_plan: [{
      source_role: "drums",
      decision: "RESCUE_PERCUSSION",
      reason: "empty-small-and-medium",
      rescue_instruments: ["drums"],
      derived_from_pass_id: "rescue:drums",
      medium_pass_id: "rescue:drums",
      pass_id: "percussion_rescue:drums",
    }],
    models: {
      ...healthy.models,
      percussion_rescue: {
        protocol_version: 1,
        role: "drums",
        input: {
          bytes: healthy.inputs[0]!.bytes,
          sha256: healthy.inputs[0]!.sha256,
        },
        provider: {
          family: "Omnizart",
          version: "0.6.3",
          repository: "Music-and-Culture-Technology-Lab/omnizart",
          repository_url: "https://github.com/Music-and-Culture-Technology-Lab/omnizart",
          commit: "bcd8cb44d4da66ce87df10b6abee5c35a8cc2886",
          license: "MIT",
          license_url: "https://github.com/Music-and-Culture-Technology-Lab/omnizart/blob/bcd8cb44d4da66ce87df10b6abee5c35a8cc2886/LICENSE",
        },
        model: {
          name: "drum_keras",
          release_tag: "checkpoints-20211001",
          release_url: "https://github.com/Music-and-Culture-Technology-Lab/omnizart/releases/tag/checkpoints-20211001",
          files: [
            { path: "configurations.yaml", bytes: 4_183, sha256: "2f7b0b0b7f41f324b8ac38e8cdd53df949a965f09d4ee1f7fb35bd9d76ae6755" },
            { path: "saved_model.pb", bytes: 1_829_175, sha256: "6536f2fd67472cf8fcaea89888410eb6c09b4e3ac72664cb9fffe7441aa6559b" },
            { path: "variables/variables.index", bytes: 5_018, sha256: "dde6e23dd1a5d2452a8c62cc08ea3e73b8a482d7f285103870587cf0ac958600" },
            { path: "variables/variables.data-00000-of-00001", bytes: 31_090_686, sha256: "9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464" },
          ],
        },
        mapping: {
          profile: "omnizart-three-class-gm-v1",
          instrument: "drums",
          event_duration_seconds: 0.05,
          velocity: 100,
          gm: [
            { source_class: "bass_drum", gm_pitch: 35, gm_name: "Acoustic Bass Drum" },
            { source_class: "snare", gm_pitch: 38, gm_name: "Acoustic Snare" },
            { source_class: "hihat", gm_pitch: 42, gm_name: "Closed Hi-Hat" },
          ],
        },
        adapter_sha256: "d".repeat(64),
        tools: { python: "3.12.0", tensorflow: "2.20.0", pretty_midi: "0.2.10" },
        adapter_event_sha256: "e".repeat(64),
        hybrid_event_sha256: hybridEventSha,
      },
    },
    passes,
    selection: healthy.selection.map((item) => item.source_role === "drums"
      ? { source_role: "drums", pass_id: "percussion_rescue:drums" }
      : item),
  };
}

function hybridVocalRescueReceipt(midi: Buffer): Record<string, unknown> {
  const healthy = structuredClone(hybridReceipt(midi));
  const hybridEventSha = createHash("sha256").update("vocal:vocals").digest("hex");
  const passes: Array<Record<string, unknown>> = healthy.passes.map((item) => ({ ...item }));
  const vocalsBaseline = passes.find((item) => item.id === "baseline:vocals");
  if (!vocalsBaseline) throw new Error("Missing fixture vocals baseline.");
  vocalsBaseline.decoded_instruments = [];
  vocalsBaseline.decoded_note_count = 0;
  vocalsBaseline.event_sha256 = createHash("sha256").update("[]").digest("hex");
  vocalsBaseline.selected_note_count = null;
  passes.push({
    id: "rescue:vocals",
    stage: "rescue",
    source_role: "vocals",
    model_key: "refinement",
    instruments: ["voice"],
    decoded_instruments: [],
    decoded_note_count: 0,
    event_sha256: createHash("sha256").update("medium-empty-vocals").digest("hex"),
    inferred_families: [],
    derived_from_pass_id: "baseline:vocals",
    selected_note_count: null,
  });
  passes.push({
    id: "vocal_rescue:vocals",
    stage: "vocal_rescue",
    source_role: "vocals",
    model_key: "vocal_rescue",
    instruments: ["voice"],
    decoded_instruments: ["voice"],
    decoded_note_count: 2,
    event_sha256: hybridEventSha,
    inferred_families: [],
    derived_from_pass_id: "rescue:vocals",
    selected_note_count: 2,
  });
  return {
    ...healthy,
    schema_version: 5,
    rescue_plan: [{
      source_role: "vocals",
      decision: "RESCUE_VOCAL",
      reason: "empty-small-and-medium",
      rescue_instruments: ["voice"],
      derived_from_pass_id: "rescue:vocals",
      medium_pass_id: "rescue:vocals",
      pass_id: "vocal_rescue:vocals",
    }],
    models: {
      ...healthy.models,
      vocal_rescue: {
        protocol_version: 1,
        role: "vocals",
        input: {
          bytes: healthy.inputs[3]!.bytes,
          sha256: healthy.inputs[3]!.sha256,
        },
        provider: {
          family: "Spotify Basic Pitch",
          version: "0.4.0",
          repository: "spotify/basic-pitch",
          repository_url: "https://github.com/spotify/basic-pitch",
          commit: "9991303bba609a3b93089d13ec80d1d495083596",
          license: "Apache-2.0",
          license_url: "https://github.com/spotify/basic-pitch/blob/9991303bba609a3b93089d13ec80d1d495083596/LICENSE",
          release_tag: "v0.4.0",
          release_url: "https://github.com/spotify/basic-pitch/releases/tag/v0.4.0",
        },
        distribution: {
          file_name: "basic_pitch-0.4.0-py2.py3-none-any.whl",
          bytes: 758_279,
          sha256: "738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0",
          url: "https://files.pythonhosted.org/packages/99/0e/3a36d22562daeb0ae3c78ac78da3f8dba96543c5576ed57d4acb8ddbab5b/basic_pitch-0.4.0-py2.py3-none-any.whl",
        },
        model: {
          name: "ICASSP_2022",
          serialization: "ONNX",
          file: {
            path: "basic_pitch/saved_models/icassp_2022/nmp.onnx",
            bytes: 230_444,
            sha256: "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec",
          },
        },
        settings: {
          runtime: "ONNX_CPU",
          execution_mode: "ORT_SEQUENTIAL",
          intra_op_num_threads: 1,
          inter_op_num_threads: 1,
          graph_optimization_level: "ORT_ENABLE_ALL",
          model_sample_rate_hz: 22_050,
          onset_threshold: 0.5,
          frame_threshold: 0.3,
          minimum_note_length_ms: 127.7,
          minimum_frequency_hz: 65.40639132514966,
          maximum_frequency_hz: 1108.7305239074883,
          multiple_pitch_bends: false,
          melodia_trick: false,
          midi_tempo_bpm: 120,
        },
        settings_sha256: "b36c0030245db1cfc29ff0a7ba04243c6bcb474508363081cc6ef0467bdf69cd",
        mapping: {
          profile: "basic-pitch-direct-note-events-to-gm-voice-v1",
          instrument: "voice",
          gm_program_zero_based: 52,
          gm_program_name: "Choir Aahs",
          pitch_policy: "preserve-basic-pitch-integer-midi-pitch",
          velocity_policy: "stem-rms-percentile-v1",
        },
        adapter_sha256: "d".repeat(64),
        tools: {
          python: "3.10.11",
          basic_pitch: "0.4.0",
          onnxruntime: "1.19.2",
          numpy: "1.26.4",
          librosa: "0.10.2.post1",
          pretty_midi: "0.2.10",
        },
        adapter_event_sha256: "e".repeat(64),
        hybrid_event_sha256: hybridEventSha,
      },
    },
    passes,
    selection: healthy.selection.map((item) => item.source_role === "vocals"
      ? { source_role: "vocals", pass_id: "vocal_rescue:vocals" }
      : item),
  };
}

function smallReceipt(midi: Buffer) {
  return {
    schema_version: 1,
    strategy: "SOURCE_ASSISTED_MULTIPASS",
    status: "complete",
    created_at: "2026-09-08T12:01:00Z",
    inputs: receiptInputs().map((input, index) => ({
      ...input,
      instruments: [...DEFAULT_INSTRUMENTS[input.source_role]],
      note_count: 2,
      decoded_instruments: [["drums"], ["electric_bass"], ["acoustic_guitar"], ["voice"]][index],
    })),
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
    device: modelReceipt("small", "float32").device,
    tools: {
      runner: "0.1.0",
      python: "3.12.0",
      muscriptor: "0.3.0",
      torch: "2.11.0+cu128",
      huggingface_hub: "1.27.0",
    },
    output: {
      path: "transcription.mid",
      bytes: midi.length,
      sha256: createHash("sha256").update(midi).digest("hex"),
      midi_format: 1,
      track_count: 5,
      note_count: 8,
    },
  };
}

async function writeRunnerOutput(
  output: string,
  kind: "hybrid" | "small",
  mutate?: (receipt: Record<string, unknown>) => void,
) {
  const midi = multitrackMidi();
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "transcription.mid"), midi);
  const receipt = (kind === "hybrid" ? hybridReceipt(midi) : smallReceipt(midi)) as Record<string, unknown>;
  mutate?.(receipt);
  await writeFile(path.join(output, "receipt.json"), JSON.stringify(receipt));
}

async function writeRenderOutput(invocation: ProcessInvocation) {
  const midi = await readFileBuffer(invocation.args[0]!);
  const output = invocation.args[1]!;
  await mkdir(output, { recursive: true });
  for (let index = 0; index < OUTPUT_ROLES.length; index += 1) {
    await writeFile(
      path.join(output, `${String(index + 1).padStart(2, "0")}-${OUTPUT_ROLES[index]}.wav`),
      fixture.wav,
    );
  }
  const resolutionIndex = invocation.args.indexOf("--classification-resolution");
  const resolutionPath = resolutionIndex >= 0 ? invocation.args[resolutionIndex + 1] : undefined;
  const resolutionBytes = resolutionPath ? await readFileBuffer(resolutionPath) : null;
  const resolution = resolutionBytes
    ? JSON.parse(resolutionBytes.toString("utf8")) as Record<string, unknown>
    : null;
  await writeFile(path.join(output, "render-receipt.json"), JSON.stringify({
    schema_version: 1,
    status: "complete",
    created_at: "2026-09-08T12:02:00Z",
    input: {
      path: path.resolve(invocation.args[0]!),
      bytes: midi.length,
      sha256: createHash("sha256").update(midi).digest("hex"),
      midi_format: 1,
      track_count: 5,
      ticks_per_beat: 480,
    },
    renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
    fluidsynth: { path: "C:\\fixture\\fluidsynth.exe", version: "2.6.0", sha256: "d".repeat(64) },
    soundfont: { path: "C:\\fixture\\soundfont.sf2", name: "fixture", sha256: "e".repeat(64) },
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
      role_order: OUTPUT_ROLES,
      tracks: OUTPUT_ROLES.map((role, index) => ({
        index: index + 1,
        name: role,
        note_count: 2,
        channels: [role === "drums" ? 9 : index],
        programs: [index],
        candidates: [role],
        assigned_role: role,
        evidence: [
          "fixture",
          ...(resolution && index === 2
            ? ["manual review selected accompaniment from recorded candidates"]
            : []),
        ],
      })),
    },
    ...(resolution && resolutionBytes ? {
      manual_resolution: {
        ...resolution,
        resolution_sha256: createHash("sha256").update(resolutionBytes).digest("hex"),
      },
    } : {}),
    outputs: OUTPUT_ROLES.map((role, index) => ({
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

async function writeClassificationReviewOutput(invocation: ProcessInvocation) {
  const midi = await readFileBuffer(invocation.args[0]!);
  const output = invocation.args[1]!;
  const provenanceIndex = invocation.args.indexOf("--runner-provenance-sha256");
  const runnerProvenance = invocation.args[provenanceIndex + 1]!;
  const classifier = await readFileBuffer(path.join(
    process.cwd(),
    "tools",
    "symbolic-recreation",
    "symbolic_recreation",
    "midi_roles.py",
  ));
  await mkdir(output, { recursive: true });
  const receipt = {
    schema_version: 2,
    status: "needs_review",
    created_at: "2026-09-08T12:02:00Z",
    input: {
      path: path.resolve(invocation.args[0]!),
      bytes: midi.length,
      sha256: createHash("sha256").update(midi).digest("hex"),
      midi_format: 1,
      track_count: 5,
      ticks_per_beat: 480,
    },
    renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
    runner_provenance_sha256: runnerProvenance,
    classifier: {
      name: "musicue-midi-role-classifier",
      version: "2.0.0",
      source_sha256: createHash("sha256").update(classifier).digest("hex"),
    },
    classification: {
      reason: "Track 3 does not have one unambiguous musical role.",
      tracks: OUTPUT_ROLES.map((role, index) => ({
        index: index + 1,
        name: index === 2 ? "Trumpet" : role,
        note_count: 2,
        channels: [role === "drums" ? 9 : index],
        programs: [index === 2 ? 56 : index],
        candidates: index === 2 ? ["accompaniment", "lead"] : [role],
        assigned_role: index === 2 ? null : role,
        evidence: [index === 2 ? "known GM melodic family needs review" : "fixture"],
      })),
    },
  } as const;
  await writeFile(path.join(output, "classification-receipt.json"), JSON.stringify({
    ...receipt,
    subject_sha256: midiClassificationSubjectSha256(receipt),
  }));
}

async function readFileBuffer(filePath: string) {
  const { readFile } = await import("node:fs/promises");
  return readFile(filePath);
}

function successfulProcess(
  mutateHybrid?: (receipt: Record<string, unknown>) => void,
) {
  return vi.fn(async (invocation: ProcessInvocation) => {
    if (invocation.command === "fake-hybrid") {
      await writeRunnerOutput(invocation.args[0]!, "hybrid", mutateHybrid);
    } else if (invocation.command === "fake-small") {
      await writeRunnerOutput(invocation.args[0]!, "small");
    } else if (invocation.command === "fake-renderer") {
      await writeRenderOutput(invocation);
    } else throw new Error(`Unexpected fixture command: ${invocation.command}`);
    return { stdout: "", stderr: "" };
  });
}

beforeAll(async () => {
  fixture = await createFixture();
});

afterAll(async () => {
  await rm(fixture.root, { recursive: true, force: true });
});

describe("symbolic recreation profiles", () => {
  it("defaults to hybrid and parses an explicit bounded Small profile", () => {
    vi.stubEnv("MUSICUE_RECREATION_PROFILE", "");
    expect(parseSymbolicRecreationArguments(["--video-id", VIDEO_ID])).toMatchObject({
      settings: {
        profile: "hybrid",
        baseline: { model: "small", dtype: "float32", beamSize: 4 },
        refinement: { model: "medium", dtype: "float16", beamSize: 4 },
      },
    });
    expect(parseSymbolicRecreationArguments([
      "--profile", "small", "--video-id", VIDEO_ID, "--small-beam-size", "2",
    ])).toMatchObject({ settings: { profile: "small", baseline: { beamSize: 2 } } });
    expect(() => parseSymbolicRecreationArguments([
      "--profile", "small", "--video-id", VIDEO_ID, "--medium-beam-size", "2",
    ])).toThrow("Medium settings require");
    expect(() => parseSymbolicRecreationArguments([
      "--profile", "small", "--video-id", VIDEO_ID,
      "--percussion-rescue-python", "rescue-python.exe",
    ])).toThrow("Percussion rescue requires");
    expect(() => parseSymbolicRecreationArguments([
      "--profile", "small", "--video-id", VIDEO_ID,
      "--vocal-rescue-python", "rescue-python.exe",
    ])).toThrow("Vocal rescue requires");
    vi.unstubAllEnvs();
  });

  it("builds the exact pinned hybrid runner invocation", () => {
    const projectRoot = path.resolve("fixture-project");
    const settings = hybridSettings();
    if (settings.profile !== "hybrid") throw new Error("Expected hybrid fixture settings.");
    expect(buildHybridRunnerInvocation({
      projectRoot,
      outputPath: "output",
      stems: [{ role: "drums", path: "drums.wav" }, { role: "bass", path: "bass.wav" }],
      settings,
      runnerCommand: "fake-hybrid",
    })).toEqual({
      command: "fake-hybrid",
      args: [
        "output", "--stem", "drums=drums.wav", "--stem", "bass=bass.wav",
        "--device", "cuda", "--small-dtype", "float32", "--medium-dtype", "float16",
        "--small-beam-size", "4", "--medium-beam-size", "4", "--cfg-coef", "1",
      ],
      cwd: projectRoot,
    });
  });

  it("opts in to the isolated percussion rescue with an absolute executable path", () => {
    const projectRoot = path.resolve("fixture-project");
    const settings = hybridSettings();
    if (settings.profile !== "hybrid") throw new Error("Expected hybrid fixture settings.");
    const invocation = buildHybridRunnerInvocation({
      projectRoot,
      outputPath: "output",
      stems: [{ role: "drums", path: "drums.wav" }, { role: "bass", path: "bass.wav" }],
      settings,
      runnerCommand: "fake-hybrid",
      percussionRescuePython: path.join("tools", "rescue", "python.exe"),
    });
    expect(invocation.args.slice(-2)).toEqual([
      "--percussion-rescue-python",
      path.join(projectRoot, "tools", "rescue", "python.exe"),
    ]);
  });

  it("opts in to the isolated vocal rescue with an absolute executable path", () => {
    const projectRoot = path.resolve("fixture-project");
    const settings = hybridSettings();
    if (settings.profile !== "hybrid") throw new Error("Expected hybrid fixture settings.");
    const invocation = buildHybridRunnerInvocation({
      projectRoot,
      outputPath: "output",
      stems: [{ role: "vocals", path: "vocals.wav" }, { role: "other", path: "other.wav" }],
      settings,
      runnerCommand: "fake-hybrid",
      vocalRescuePython: path.join("tools", "vocal-rescue", "python.exe"),
    });
    expect(invocation.args.slice(-2)).toEqual([
      "--vocal-rescue-python",
      path.join(projectRoot, "tools", "vocal-rescue", "python.exe"),
    ]);
  });

  it("binds profile and complete stem facts into distinct fingerprints", () => {
    const hybrid = hybridSettings();
    const small = parseSymbolicRecreationArguments([
      "--video-id", VIDEO_ID, "--profile", "small",
    ]).settings;
    const input = {
      videoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      checkpointFingerprint: "b".repeat(64),
      stems: [{ role: "drums" as const, bytes: 10, sha256: "c".repeat(64) }],
    };
    expect(symbolicRecreationInputFingerprint({ ...input, settings: hybrid }))
      .not.toBe(symbolicRecreationInputFingerprint({ ...input, settings: small }));
    expect(symbolicRecreationInputFingerprint({ ...input, settings: hybrid }))
      .not.toBe(symbolicRecreationInputFingerprint({
        ...input,
        stems: [{ ...input.stems[0]!, bytes: 11 }],
        settings: hybrid,
      }));
  });

  it("strictly rejects a v2 receipt field not present in the Python contract", () => {
    const receipt = hybridReceipt(multitrackMidi()) as Record<string, unknown>;
    receipt.untrusted = true;
    expect(hybridRunnerReceiptSchema.safeParse(receipt).success).toBe(false);

    const duplicateArray = hybridReceipt(multitrackMidi());
    duplicateArray.passes[0]!.decoded_instruments.push("drums");
    expect(hybridRunnerReceiptSchema.safeParse(duplicateArray).success).toBe(false);

    const duplicatePass = hybridReceipt(multitrackMidi());
    duplicatePass.passes[1]!.id = duplicatePass.passes[0]!.id;
    expect(hybridRunnerReceiptSchema.safeParse(duplicatePass).success).toBe(false);
  });

  it("accepts only a fully role-bound, nonempty Medium rescue for an empty Small role", () => {
    const midi = multitrackMidi();
    expect(hybridRunnerReceiptSchema.safeParse({
      ...hybridReceipt(midi),
      schema_version: 3,
      rescue_plan: [],
    }).success).toBe(true);

    const receipt = hybridRescueReceipt(midi);
    expect(hybridRunnerReceiptSchema.safeParse(receipt).success).toBe(true);

    const missingPlan = structuredClone(receipt);
    delete missingPlan.rescue_plan;
    expect(hybridRunnerReceiptSchema.safeParse(missingPlan).success).toBe(false);

    const wrongAllowlist = structuredClone(receipt);
    const plans = wrongAllowlist.rescue_plan as Array<Record<string, unknown>>;
    plans[0]!.rescue_instruments = ["electric_bass"];
    expect(hybridRunnerReceiptSchema.safeParse(wrongAllowlist).success).toBe(false);

    const emptyMedium = structuredClone(receipt);
    const emptyPass = (emptyMedium.passes as Array<Record<string, unknown>>)
      .find((item) => item.id === "rescue:bass");
    if (!emptyPass) throw new Error("Missing fixture Medium rescue.");
    emptyPass.decoded_instruments = [];
    emptyPass.decoded_note_count = 0;
    expect(hybridRunnerReceiptSchema.safeParse(emptyMedium).success).toBe(false);

    const selectedEmptySmall = structuredClone(receipt);
    const selection = selectedEmptySmall.selection as Array<Record<string, unknown>>;
    selection[1]!.pass_id = "baseline:bass";
    expect(hybridRunnerReceiptSchema.safeParse(selectedEmptySmall).success).toBe(false);

    expect(hybridRunnerReceiptSchema.safeParse({
      ...receipt,
      schema_version: 2,
    }).success).toBe(false);
  });

  it("accepts only the pinned drums-only schema-v4 percussion rescue", () => {
    const receipt = hybridPercussionRescueReceipt(multitrackMidi());
    expect(hybridRunnerReceiptSchema.safeParse(receipt).success).toBe(true);

    const wrongRole = structuredClone(receipt);
    (wrongRole.models as Record<string, Record<string, unknown>>)
      .percussion_rescue!.role = "other";
    expect(hybridRunnerReceiptSchema.safeParse(wrongRole).success).toBe(false);

    const wrongWeight = structuredClone(receipt);
    const percussion = (wrongWeight.models as Record<string, Record<string, unknown>>)
      .percussion_rescue!;
    const model = percussion.model as { files: Array<Record<string, unknown>> };
    model.files[3]!.sha256 = "0".repeat(64);
    expect(hybridRunnerReceiptSchema.safeParse(wrongWeight).success).toBe(false);

    const wrongInput = structuredClone(receipt);
    (wrongInput.models as Record<string, Record<string, unknown>>)
      .percussion_rescue!.input = { bytes: 1, sha256: "0".repeat(64) };
    expect(hybridRunnerReceiptSchema.safeParse(wrongInput).success).toBe(false);

    const selectedEmptyMedium = structuredClone(receipt);
    const selection = selectedEmptyMedium.selection as Array<Record<string, unknown>>;
    selection[0]!.pass_id = "rescue:drums";
    expect(hybridRunnerReceiptSchema.safeParse(selectedEmptyMedium).success).toBe(false);

    const zeroDedicated = structuredClone(receipt);
    const dedicated = (zeroDedicated.passes as Array<Record<string, unknown>>)
      .find((item) => item.id === "percussion_rescue:drums");
    if (!dedicated) throw new Error("Missing fixture percussion pass.");
    dedicated.decoded_note_count = 0;
    dedicated.decoded_instruments = [];
    expect(hybridRunnerReceiptSchema.safeParse(zeroDedicated).success).toBe(false);
  });

  it("accepts only the pinned vocals-only schema-v5 Basic Pitch rescue", () => {
    const receipt = hybridVocalRescueReceipt(multitrackMidi());
    expect(hybridRunnerReceiptSchema.safeParse(receipt).success).toBe(true);

    const wrongRole = structuredClone(receipt);
    (wrongRole.models as Record<string, Record<string, unknown>>)
      .vocal_rescue!.role = "other";
    expect(hybridRunnerReceiptSchema.safeParse(wrongRole).success).toBe(false);

    const wrongModel = structuredClone(receipt);
    const vocal = (wrongModel.models as Record<string, Record<string, unknown>>)
      .vocal_rescue!;
    (vocal.model as { file: Record<string, unknown> }).file.sha256 = "0".repeat(64);
    expect(hybridRunnerReceiptSchema.safeParse(wrongModel).success).toBe(false);

    const wrongSettings = structuredClone(receipt);
    const settings = (wrongSettings.models as Record<string, Record<string, unknown>>)
      .vocal_rescue!.settings as Record<string, unknown>;
    settings.melodia_trick = true;
    expect(hybridRunnerReceiptSchema.safeParse(wrongSettings).success).toBe(false);

    const selectedEmptyMedium = structuredClone(receipt);
    const selection = selectedEmptyMedium.selection as Array<Record<string, unknown>>;
    selection[3]!.pass_id = "rescue:vocals";
    expect(hybridRunnerReceiptSchema.safeParse(selectedEmptyMedium).success).toBe(false);

    const zeroDedicated = structuredClone(receipt);
    const dedicated = (zeroDedicated.passes as Array<Record<string, unknown>>)
      .find((item) => item.id === "vocal_rescue:vocals");
    if (!dedicated) throw new Error("Missing fixture vocal pass.");
    dedicated.decoded_note_count = 0;
    dedicated.decoded_instruments = [];
    expect(hybridRunnerReceiptSchema.safeParse(zeroDedicated).success).toBe(false);
  });

  it("matches the Python classification subject and rejects altered evidence", () => {
    const classification = {
      reason: "ambiguous",
      tracks: [{
        index: 2,
        name: "Trumpet",
        note_count: 9,
        channels: [1],
        programs: [56],
        candidates: ["accompaniment", "lead"] as const,
        assigned_role: null,
        evidence: ["known family"],
      }],
    };
    const subject = midiClassificationSubjectSha256({
      input: {
        bytes: 42,
        sha256: "a".repeat(64),
        midi_format: 1,
        track_count: 3,
        ticks_per_beat: 480,
      },
      runner_provenance_sha256: "b".repeat(64),
      classifier: {
        name: "musicue-midi-role-classifier",
        version: "2.0.0",
        source_sha256: "c".repeat(64),
      },
      classification,
    });
    expect(subject).toBe("5cebc79147d5417e8b4233a473369e66fb060c394832f07b200729bdc3f37a76");
    const receipt = {
      schema_version: 2,
      status: "needs_review",
      created_at: "2026-09-08T12:02:00Z",
      input: {
        path: "C:\\fixture\\transcription.mid",
        bytes: 42,
        sha256: "a".repeat(64),
        midi_format: 1,
        track_count: 3,
        ticks_per_beat: 480,
      },
      renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
      runner_provenance_sha256: "b".repeat(64),
      classifier: {
        name: "musicue-midi-role-classifier",
        version: "2.0.0",
        source_sha256: "c".repeat(64),
      },
      subject_sha256: subject,
      classification,
    } as const;
    expect(midiClassificationReceiptSchema.safeParse(receipt).success).toBe(true);
    expect(midiClassificationReceiptSchema.safeParse({
      ...receipt,
      classification: { ...classification, reason: "edited" },
    }).success).toBe(false);
  });

  it("atomically creates and resumes a hybrid profile under its own path", async () => {
    const runProcess = successfulProcess();
    const runOptions = options("out-hybrid");
    const created = await runSymbolicRecreation(runOptions, { runProcess });
    expect(created).toMatchObject({
      status: "created",
      destination: path.join(fixture.root, "out-hybrid", "hybrid", VIDEO_ID),
      manifest: {
        profile: "hybrid",
        execution: "HYBRID",
        fallbackReason: null,
        review: { required: true, promoted: false },
      },
    });
    expect(runProcess.mock.calls.map(([invocation]) => invocation.command))
      .toEqual(["fake-hybrid", "fake-renderer"]);
    expect(symbolicRecreationManifestSchema.safeParse({
      ...created.manifest,
      execution: "SMALL",
    }).success).toBe(false);
    await expect(runSymbolicRecreation(runOptions, { runProcess })).resolves.toMatchObject({
      status: "resumed",
      manifest: { execution: "HYBRID" },
    });
    expect(runProcess).toHaveBeenCalledTimes(2);

    await expect(verifyExistingSymbolicRecreation(runOptions)).resolves.toMatchObject({
      status: "resumed",
      destination: path.join(fixture.root, "out-hybrid", "hybrid", VIDEO_ID),
      manifest: { execution: "HYBRID" },
    });

    const missingOptions = options("out-verification-only-missing");
    await expect(verifyExistingSymbolicRecreation(missingOptions)).rejects.toThrow();
    await expect(stat(path.join(
      fixture.root,
      "out-verification-only-missing",
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("queues, explicitly resolves, and preserves an ambiguous MIDI classification", async () => {
    const outputRoot = "out-classification-review";
    const runOptions = options(outputRoot);
    const reviewState: { resolutionPath?: string } = {};
    const runProcess = vi.fn(async (invocation: ProcessInvocation) => {
      if (invocation.command === "fake-hybrid") {
        await writeRunnerOutput(invocation.args[0]!, "hybrid");
      } else if (invocation.command === "fake-renderer") {
        if (invocation.args.includes("--classification-resolution")) {
          if (reviewState.resolutionPath) {
            const changed = JSON.parse(
              (await readFileBuffer(reviewState.resolutionPath)).toString("utf8"),
            ) as { reviewed_by: string };
            changed.reviewed_by = "Concurrent queue tamper";
            await writeFile(reviewState.resolutionPath, JSON.stringify(changed));
          }
          await writeRenderOutput(invocation);
        } else {
          await writeClassificationReviewOutput(invocation);
          throw Object.assign(new Error("renderer exited with code 3"), {
            stderr: "review required: MIDI role classification needs review",
          });
        }
      }
      return { stdout: "", stderr: "" };
    });

    await expect(runSymbolicRecreation(runOptions, { runProcess }))
      .rejects.toThrow("library:classification -- show");
    const profileRoot = path.join(fixture.root, outputRoot, "hybrid");
    const reviews = await findMidiClassificationReviews({
      profileRoot,
      videoId: VIDEO_ID,
    });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      context: { youtubeVideoId: VIDEO_ID, expectedRoles: OUTPUT_ROLES },
      resolution: null,
      receipt: {
        classifier: { name: "musicue-midi-role-classifier", version: "2.0.0" },
        classification: {
          tracks: expect.arrayContaining([
            expect.objectContaining({
              index: 3,
              candidates: ["accompaniment", "lead"],
              assigned_role: null,
            }),
          ]),
        },
      },
    });
    await expect(runSymbolicRecreation(runOptions, { runProcess }))
      .rejects.toThrow("classification still needs review");
    expect(runProcess).toHaveBeenCalledTimes(2);
    await expect(approveMidiClassificationReview({
      directory: reviews[0]!.directory,
      reviewedBy: "Fixture reviewer",
      assignments: new Map([[3, "accompaniment"]]),
    })).resolves.toMatchObject({
      resolution: {
        reviewed_by: "Fixture reviewer",
        assignments: [{ track_index: 3, assigned_role: "accompaniment" }],
      },
    });
    reviewState.resolutionPath = reviews[0]!.resolutionPath;
    await expect(approveMidiClassificationReview({
      directory: reviews[0]!.directory,
      reviewedBy: "Second reviewer",
      assignments: new Map([[3, "lead"]]),
    })).rejects.toThrow("immutable decision");

    const created = await runSymbolicRecreation(runOptions, { runProcess });
    expect(created).toMatchObject({
      status: "created",
      manifest: {
        artifacts: {
          classificationReceipt: "classification-receipt.json",
          classificationResolution: "classification-resolution.json",
        },
      },
    });
    expect(runProcess.mock.calls.map(([invocation]) => invocation.command))
      .toEqual(["fake-hybrid", "fake-renderer", "fake-hybrid", "fake-renderer"]);
    const resolutionPath = path.join(created.destination, "classification-resolution.json");
    const resolution = JSON.parse(
      (await readFileBuffer(resolutionPath)).toString("utf8"),
    ) as { reviewed_by: string };
    expect(resolution.reviewed_by).toBe("Fixture reviewer");
    resolution.reviewed_by = "Tampered reviewer";
    await writeFile(resolutionPath, JSON.stringify(resolution));
    await expect(runSymbolicRecreation(runOptions, { runProcess }))
      .rejects.toThrow("classification evidence is stale or changed");
    expect(runProcess).toHaveBeenCalledTimes(4);
  });

  it("runs the real approved-audition path without inference, network, database, or recreation changes", async () => {
    const recreationOptions = options("out-real-approved-audition-source");
    const runProcess = successfulProcess();
    await runSymbolicRecreation(recreationOptions, { runProcess });
    expect(runProcess).toHaveBeenCalledTimes(2);

    const identity = {
      videoId: VIDEO_ID,
      videoTitle: "Fixture Artist - Fixture Song",
      channelId: "fixture-channel",
    };
    await writeFile(path.join(fixture.root, "approved-real.json"), JSON.stringify({
      schemaVersion: 1,
      records: [{
        decision: "APPROVED",
        identity: {
          ...identity,
          approvalFingerprint: youtubeApprovalFingerprint(identity),
        },
        reviewedAt: "2026-09-08T12:00:00.000Z",
        associationConfirmed: true,
        song: {
          slug: "fixture-song",
          title: "Fixture Song",
          artist: "Fixture Artist",
          album: null,
          releaseYear: 2000,
          releaseYearEvidenceUrl: "https://example.test/fixture-song",
          titleAliases: [],
          artistAliases: [],
          genres: ["Pop"],
          difficulty: "MEDIUM",
        },
      }],
    }));
    await writeFile(path.join(fixture.root, "database.sentinel"), "database untouched\n");
    const ignoredOutput = "out-real-approved-audition";
    const before = await snapshotFixtureOutside(fixture.root, ignoredOutput);
    const fetchSpy = vi.fn(async () => {
      throw new Error("Network access is forbidden during local audition.");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("UV_PATH", path.join(fixture.root, "forbidden-inference-runner.exe"));
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("POSTGRES_URL", "postgresql://127.0.0.1:1/forbidden-audition-db");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "forbidden-audition-blob-token");
    try {
      const result = await prepareApprovedSymbolicAuditions({
        ...parseApprovedAuditionArguments([]),
        reviewedPath: "approved-real.json",
        inventoryPath: "inventory.json",
        checkpointRoot: "checkpoints",
        mediaRoot: "media",
        recreationRoot: "out-real-approved-audition-source",
        outputRoot: ignoredOutput,
      }, { projectRoot: fixture.root });
      expect(result).toMatchObject({
        approvedCount: 1,
        failures: [],
        skipped: [],
        entries: [{ videoId: VIDEO_ID, title: "Fixture Song", artist: "Fixture Artist" }],
      });
      expect(result.indexPath).toBe(path.join(
        fixture.root,
        ignoredOutput,
        "hybrid",
        "approved",
        "index.html",
      ));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await readFileBuffer(path.join(fixture.root, "database.sentinel")))
        .toEqual(Buffer.from("database untouched\n"));
      expect(await snapshotFixtureOutside(fixture.root, ignoredOutput)).toEqual(before);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
    expect(runProcess).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("retries transient Windows errors without replacing the atomic directory rename", async () => {
    const runProcess = successfulProcess();
    const observedDelays: number[] = [];
    const renameDirectory = vi.fn(async (source: string, destination: string) => {
      if (renameDirectory.mock.calls.length === 1) {
        throw Object.assign(new Error("scanner temporarily holds the directory"), {
          code: "EPERM",
        });
      }
      if (renameDirectory.mock.calls.length === 2) {
        throw Object.assign(new Error("indexer temporarily holds the directory"), {
          code: "EACCES",
        });
      }
      await rename(source, destination);
    });
    const runOptions = options("out-transient-rename");

    await expect(runSymbolicRecreation(runOptions, {
      runProcess,
      renameDirectory,
      wait: async (delayMs) => {
        observedDelays.push(delayMs);
      },
    })).resolves.toMatchObject({ status: "created" });

    expect(renameDirectory).toHaveBeenCalledTimes(3);
    expect(observedDelays).toEqual([50, 100]);
    expect(await readdir(path.join(fixture.root, "out-transient-rename", "hybrid")))
      .toEqual([VIDEO_ID]);
  });

  it("bounds persistent Windows rename retries and cleans the unpromoted staging directory", async () => {
    const runProcess = successfulProcess();
    const wait = vi.fn(async (delayMs: number) => {
      void delayMs;
    });
    const renameDirectory = vi.fn(async () => {
      throw Object.assign(new Error("directory remains busy"), { code: "EBUSY" });
    });
    const runOptions = options("out-persistent-rename");

    await expect(runSymbolicRecreation(runOptions, {
      runProcess,
      renameDirectory,
      wait,
    })).rejects.toMatchObject({ code: "EBUSY" });

    expect(renameDirectory).toHaveBeenCalledTimes(8);
    expect(wait.mock.calls.map(([delayMs]) => delayMs))
      .toEqual([50, 100, 200, 400, 800, 1_600, 3_200]);
    expect(await readdir(path.join(fixture.root, "out-persistent-rename", "hybrid")))
      .toEqual([]);
  });

  it("creates the explicit Small profile in a separate destination", async () => {
    const runProcess = successfulProcess();
    const result = await runSymbolicRecreation(options("out-small", "small"), { runProcess });
    expect(result.destination).toBe(path.join(fixture.root, "out-small", "small", VIDEO_ID));
    expect(result.manifest).toMatchObject({
      profile: "small",
      execution: "SMALL",
      fallbackReason: null,
    });
    expect(runProcess.mock.calls.map(([invocation]) => invocation.command))
      .toEqual(["fake-small", "fake-renderer"]);
  });

  it("falls back only for the stable Medium-refinement marker and records why", async () => {
    const invocations: ProcessInvocation[] = [];
    const runProcess = vi.fn(async (invocation: ProcessInvocation) => {
      invocations.push(invocation);
      if (invocation.command === "fake-hybrid") {
        throw Object.assign(new Error("hybrid exited with code 4"), {
          stderr: "MUSICUE_HYBRID_REFINEMENT_UNAVAILABLE: Medium ran out of VRAM",
        });
      }
      if (invocation.command === "fake-small") {
        await writeRunnerOutput(invocation.args[0]!, "small");
      } else if (invocation.command === "fake-renderer") {
        await writeRenderOutput(invocation);
      }
      return { stdout: "", stderr: "" };
    });
    const result = await runSymbolicRecreation(options("out-fallback"), { runProcess });
    expect(result.manifest).toMatchObject({
      profile: "hybrid",
      execution: "SMALL_FALLBACK",
      fallbackReason: "Medium ran out of VRAM",
      runner: { schemaVersion: 1, strategy: "SOURCE_ASSISTED_MULTIPASS" },
    });
    expect(invocations.map((invocation) => invocation.command))
      .toEqual(["fake-hybrid", "fake-small", "fake-renderer"]);
  });

  it("does not fall back for generic runner failures and removes atomic staging", async () => {
    const runProcess = vi.fn(async () => {
      throw Object.assign(new Error(
        "MUSICUE_HYBRID_REFINEMENT_UNAVAILABLE in an untrusted exception message",
      ), {
        stderr: "error: invalid baseline input",
      });
    });
    const runOptions = options("out-generic-failure");
    await expect(runSymbolicRecreation(runOptions, { runProcess }))
      .rejects.toThrow("untrusted exception message");
    expect(runProcess).toHaveBeenCalledTimes(1);
    const profileRoot = path.join(fixture.root, "out-generic-failure", "hybrid");
    expect(await readdir(profileRoot)).toEqual([]);
  });

  it("rejects invalid successful receipts without fallback and cleans staging", async () => {
    const runProcess = successfulProcess((receipt) => {
      receipt.untrusted = true;
    });
    const runOptions = options("out-invalid-receipt");
    await expect(runSymbolicRecreation(runOptions, { runProcess })).rejects.toThrow();
    expect(runProcess).toHaveBeenCalledTimes(1);
    expect(await readdir(path.join(fixture.root, "out-invalid-receipt", "hybrid")))
      .toEqual([]);
  });
});
