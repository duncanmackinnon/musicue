import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  DEMO_PUZZLES,
  getDemoScore,
  type DemoPuzzle,
  type DemoScore,
  type DemoStem,
  type DemoSynthesisRole,
} from "../src/data";

export const DEMO_SAMPLE_RATE = 44_100;
export const DEMO_BITS_PER_SAMPLE = 16;
export const DEMO_CHANNELS = 1;
export const DEMO_DURATION_SECONDS = 24;
export const DEMO_FRAME_COUNT = DEMO_SAMPLE_RATE * DEMO_DURATION_SECONDS;
export const DEMO_GENERATOR_VERSION = 1;

const TWO_PI = Math.PI * 2;

export type GeneratedStemManifest = {
  slot: number;
  instrument: string;
  label: string;
  fileName: string;
  storageKey: string;
  relativePath: string;
  sha256: string;
  bytes: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  frameCount: number;
  durationSeconds: number;
  waveformPeaks: number[];
};

export type GeneratedPuzzleManifest = {
  id: string;
  slug: string;
  title: string;
  artist: string;
  aliases: readonly string[];
  artistAliases: readonly string[];
  cover: DemoPuzzle["cover"];
  hints: DemoPuzzle["hints"];
  rights: DemoPuzzle["rights"];
  stems: GeneratedStemManifest[];
};

export type DemoAudioManifest = {
  generator: "musicue-pcm-synth";
  generatorVersion: number;
  format: {
    codec: "PCM";
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    frameCount: number;
    durationSeconds: number;
  };
  puzzles: GeneratedPuzzleManifest[];
};

export type WavHeader = {
  riff: string;
  wave: string;
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataBytes: number;
  frameCount: number;
  durationSeconds: number;
};

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const positiveModulo = (value: number, divisor: number) =>
  ((value % divisor) + divisor) % divisor;

const midiFrequency = (midi: number) =>
  440 * 2 ** ((midi - 69) / 12);

const triangle = (phase: number) =>
  (2 / Math.PI) * Math.asin(Math.sin(phase));

const deterministicNoise = (frame: number, seed: number) => {
  let value = (frame + seed * 0x9e3779b1) | 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  return ((value >>> 0) / 0x7fffffff - 1) * 0.9;
};

const noteEnvelope = (
  noteTime: number,
  noteDuration: number,
  attackSeconds: number,
  releaseSeconds: number,
) => {
  const attack = Math.min(1, noteTime / attackSeconds);
  const release = Math.min(1, (noteDuration - noteTime) / releaseSeconds);
  return clamp(Math.min(attack, release), 0, 1);
};

const melodySample = (time: number, score: DemoScore) => {
  const secondsPerBeat = 60 / score.tempo;
  const noteDuration = secondsPerBeat * score.stepBeats;
  const notePosition = time / noteDuration;
  const noteIndex = Math.floor(notePosition) % score.melody.length;
  const midi = score.melody[noteIndex];
  if (midi === null) {
    return 0;
  }
  const noteTime = positiveModulo(time, noteDuration);
  const envelope = noteEnvelope(noteTime, noteDuration, 0.014, 0.1);
  const phase = TWO_PI * midiFrequency(midi) * noteTime;
  return (Math.sin(phase) * 0.54 + triangle(phase) * 0.34) * envelope * 0.72;
};

const harmonySample = (time: number, score: DemoScore) => {
  const secondsPerBeat = 60 / score.tempo;
  const barDuration = secondsPerBeat * 4;
  const barIndex = Math.floor(time / barDuration);
  const root = score.chordRoots[barIndex % score.chordRoots.length];
  const third = score.minor ? 3 : 4;
  const barTime = positiveModulo(time, barDuration);
  const envelope = noteEnvelope(barTime, barDuration, 0.12, 0.3);
  const frequencies = [root, root + third, root + 7].map(midiFrequency);
  const pad = frequencies.reduce((sum, frequency, index) => {
    const phase = TWO_PI * frequency * time + index * 0.37;
    return sum + Math.sin(phase) * 0.22 + triangle(phase) * 0.06;
  }, 0);
  return pad * envelope * 0.6;
};

const bassSample = (time: number, score: DemoScore) => {
  const secondsPerBeat = 60 / score.tempo;
  const beat = time / secondsPerBeat;
  const barIndex = Math.floor(beat / 4);
  const root = score.chordRoots[barIndex % score.chordRoots.length] - 12;
  const beatTime = positiveModulo(time, secondsPerBeat);
  const envelope = noteEnvelope(beatTime, secondsPerBeat, 0.008, 0.16);
  const frequency = midiFrequency(root);
  const phase = TWO_PI * frequency * time;
  return (Math.sin(phase) * 0.72 + triangle(phase) * 0.2) * envelope * 0.72;
};

const counterSample = (time: number, score: DemoScore) => {
  const secondsPerBeat = 60 / score.tempo;
  const stepDuration = secondsPerBeat / 2;
  const step = Math.floor(time / stepDuration);
  const barIndex = Math.floor(step / 8);
  const root = score.chordRoots[barIndex % score.chordRoots.length] + 12;
  const intervals = score.minor ? [0, 3, 7, 12, 7, 3] : [0, 4, 7, 12, 7, 4];
  const midi = root + intervals[step % intervals.length];
  const stepTime = positiveModulo(time, stepDuration);
  const envelope = noteEnvelope(stepTime, stepDuration, 0.005, 0.11);
  const phase = TWO_PI * midiFrequency(midi) * stepTime;
  return (triangle(phase) * 0.6 + Math.sin(phase * 2) * 0.13) * envelope * 0.56;
};

const percussionSample = (time: number, frame: number, score: DemoScore) => {
  const secondsPerBeat = 60 / score.tempo;
  const beat = time / secondsPerBeat;
  const beatIndex = Math.floor(beat);
  const beatTime = positiveModulo(time, secondsPerBeat);
  const halfBeatDuration = secondsPerBeat / 2;
  const halfBeatTime = positiveModulo(time, halfBeatDuration);
  const noise = deterministicNoise(frame, score.timbreSeed);

  const kick =
    beatTime < 0.2
      ? Math.sin(TWO_PI * (86 * beatTime - 105 * beatTime ** 2)) *
        Math.exp(-beatTime * 18)
      : 0;
  const snare =
    beatIndex % 4 === 1 || beatIndex % 4 === 3
      ? noise * Math.exp(-beatTime * 24) * 0.58
      : 0;
  const hat = noise * Math.exp(-halfBeatTime * 90) * 0.24;
  const bell =
    score.slug === "frere-jacques"
      ? Math.sin(TWO_PI * 880 * beatTime) * Math.exp(-beatTime * 12) * 0.18
      : 0;
  return (kick * 0.72 + snare + hat + bell) * 0.62;
};

const sampleForRole = (
  role: DemoSynthesisRole,
  time: number,
  frame: number,
  score: DemoScore,
) => {
  switch (role) {
    case "percussion":
      return percussionSample(time, frame, score);
    case "bass":
      return bassSample(time, score);
    case "harmony":
      return harmonySample(time, score);
    case "counter":
      return counterSample(time, score);
    case "melody":
      return melodySample(time, score);
  }
};

export function synthesizeStem(
  score: DemoScore,
  role: DemoSynthesisRole,
  durationSeconds = DEMO_DURATION_SECONDS,
): Float32Array {
  const frameCount = Math.round(DEMO_SAMPLE_RATE * durationSeconds);
  const samples = new Float32Array(frameCount);
  const edgeFadeSeconds = 0.025;

  for (let frame = 0; frame < frameCount; frame += 1) {
    const time = frame / DEMO_SAMPLE_RATE;
    const edgeEnvelope = clamp(
      Math.min(time / edgeFadeSeconds, (durationSeconds - time) / edgeFadeSeconds),
      0,
      1,
    );
    samples[frame] = clamp(
      sampleForRole(role, time, frame, score) * edgeEnvelope,
      -1,
      1,
    );
  }
  return samples;
}

export function encodeMonoPcm16Wav(
  samples: Float32Array,
  sampleRate = DEMO_SAMPLE_RATE,
): Buffer {
  const bytesPerSample = DEMO_BITS_PER_SAMPLE / 8;
  const dataBytes = samples.length * bytesPerSample;
  const wav = Buffer.alloc(44 + dataBytes);

  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(DEMO_CHANNELS, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * DEMO_CHANNELS * bytesPerSample, 28);
  wav.writeUInt16LE(DEMO_CHANNELS * bytesPerSample, 32);
  wav.writeUInt16LE(DEMO_BITS_PER_SAMPLE, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);

  for (let frame = 0; frame < samples.length; frame += 1) {
    const sample = clamp(samples[frame], -1, 1);
    const pcm = Math.round(sample < 0 ? sample * 32_768 : sample * 32_767);
    wav.writeInt16LE(pcm, 44 + frame * bytesPerSample);
  }
  return wav;
}

export function parseWavHeader(wav: Buffer): WavHeader {
  if (wav.length < 44) {
    throw new Error("WAV data is shorter than the canonical PCM header.");
  }
  const channels = wav.readUInt16LE(22);
  const sampleRate = wav.readUInt32LE(24);
  const bitsPerSample = wav.readUInt16LE(34);
  const dataBytes = wav.readUInt32LE(40);
  const bytesPerFrame = channels * (bitsPerSample / 8);
  const frameCount = dataBytes / bytesPerFrame;
  return {
    riff: wav.toString("ascii", 0, 4),
    wave: wav.toString("ascii", 8, 12),
    audioFormat: wav.readUInt16LE(20),
    channels,
    sampleRate,
    byteRate: wav.readUInt32LE(28),
    blockAlign: wav.readUInt16LE(32),
    bitsPerSample,
    dataBytes,
    frameCount,
    durationSeconds: frameCount / sampleRate,
  };
}

export function createWaveformPeaks(samples: Float32Array, buckets = 96) {
  const peaks: number[] = [];
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = Math.floor((bucket * samples.length) / buckets);
    const end = Math.floor(((bucket + 1) * samples.length) / buckets);
    let peak = 0;
    for (let frame = start; frame < end; frame += 1) {
      peak = Math.max(peak, Math.abs(samples[frame]));
    }
    peaks.push(Number(peak.toFixed(4)));
  }
  return peaks;
}

const generateStem = async (
  outputRoot: string,
  puzzle: DemoPuzzle,
  stem: DemoStem,
): Promise<GeneratedStemManifest> => {
  const score = getDemoScore(puzzle.slug);
  const samples = synthesizeStem(score, stem.synthesisRole, puzzle.durationSeconds);
  const wav = encodeMonoPcm16Wav(samples);
  const header = parseWavHeader(wav);
  const puzzleDirectory = path.join(outputRoot, puzzle.slug);
  const outputPath = path.join(puzzleDirectory, stem.fileName);
  await mkdir(puzzleDirectory, { recursive: true });
  await writeFile(outputPath, wav);

  return {
    slot: stem.slot,
    instrument: stem.instrument,
    label: stem.label,
    fileName: stem.fileName,
    storageKey: stem.storageKey,
    relativePath: path.posix.join(puzzle.slug, stem.fileName),
    sha256: createHash("sha256").update(wav).digest("hex"),
    bytes: wav.length,
    sampleRate: header.sampleRate,
    channels: header.channels,
    bitsPerSample: header.bitsPerSample,
    frameCount: header.frameCount,
    durationSeconds: header.durationSeconds,
    waveformPeaks: createWaveformPeaks(samples),
  };
};

export async function generateDemoAudio(
  outputRoot = path.resolve(process.cwd(), process.env.MEDIA_ROOT ?? "var/media", "demo"),
): Promise<DemoAudioManifest> {
  const puzzles: GeneratedPuzzleManifest[] = [];
  await mkdir(outputRoot, { recursive: true });

  for (const puzzle of DEMO_PUZZLES) {
    const stems: GeneratedStemManifest[] = [];
    for (const demoStem of puzzle.stems) {
      stems.push(await generateStem(outputRoot, puzzle, demoStem));
    }
    puzzles.push({
      id: puzzle.id,
      slug: puzzle.slug,
      title: puzzle.title,
      artist: puzzle.artist,
      aliases: puzzle.aliases,
      artistAliases: puzzle.artistAliases,
      cover: puzzle.cover,
      hints: puzzle.hints,
      rights: puzzle.rights,
      stems,
    });
  }

  const manifest: DemoAudioManifest = {
    generator: "musicue-pcm-synth",
    generatorVersion: DEMO_GENERATOR_VERSION,
    format: {
      codec: "PCM",
      sampleRate: DEMO_SAMPLE_RATE,
      channels: DEMO_CHANNELS,
      bitsPerSample: DEMO_BITS_PER_SAMPLE,
      frameCount: DEMO_FRAME_COUNT,
      durationSeconds: DEMO_DURATION_SECONDS,
    },
    puzzles,
  };
  await writeFile(
    path.join(outputRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  const outputRoot = path.resolve(process.cwd(), process.env.MEDIA_ROOT ?? "var/media", "demo");
  generateDemoAudio(outputRoot)
    .then((manifest) => {
      const stemCount = manifest.puzzles.reduce(
        (total, puzzle) => total + puzzle.stems.length,
        0,
      );
      process.stdout.write(
        `Generated ${stemCount} aligned demo stems in ${path.relative(process.cwd(), outputRoot)}.\n`,
      );
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
      process.exitCode = 1;
    });
}
