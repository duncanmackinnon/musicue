import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  DEMO_BITS_PER_SAMPLE,
  DEMO_CHANNELS,
  DEMO_DURATION_SECONDS,
  DEMO_FRAME_COUNT,
  DEMO_SAMPLE_RATE,
  createWaveformPeaks,
  encodeMonoPcm16Wav,
  parseWavHeader,
  synthesizeStem,
} from "../../scripts/generate-demo-audio";
import { DEMO_PUZZLES } from "./demo-catalogue";
import { getDemoScore } from "./demo-scores";

describe("demo catalogue", () => {
  it("contains five complete public-domain demonstration puzzles", () => {
    expect(DEMO_PUZZLES).toHaveLength(5);
    for (const puzzle of DEMO_PUZZLES) {
      expect(puzzle.demo).toBe(true);
      expect(puzzle.durationSeconds).toBe(24);
      expect(puzzle.hints.length).toBeGreaterThanOrEqual(3);
      expect(puzzle.aliases.length).toBeGreaterThan(0);
      expect(puzzle.rights).toMatchObject({ status: "PUBLIC_DOMAIN" });
      expect(puzzle.rights.sourceUrl).toMatch(/^https:\/\//);
      expect(puzzle.rights.rationale).toContain("new software-synthesized");
      expect(puzzle.cover.path).toMatch(/^\/demo\/artwork\/signal-\d\d\.svg$/);
      expect(puzzle.stems.length).toBeGreaterThanOrEqual(4);
      expect(puzzle.stems.length).toBeLessThanOrEqual(6);
      expect(puzzle.stems.map((stem) => stem.slot)).toEqual(
        Array.from({ length: puzzle.stems.length }, (_, index) => index + 1),
      );
      for (const stem of puzzle.stems) {
        expect(stem.storageKey).toBe(`demo/${puzzle.slug}/${stem.fileName}`);
        expect(stem.storageKey).not.toContain("public/");
      }
    }
  });

  it("uses unique identifiers, slugs, cover assets, and storage keys", () => {
    const ids = DEMO_PUZZLES.map((puzzle) => puzzle.id);
    const slugs = DEMO_PUZZLES.map((puzzle) => puzzle.slug);
    const covers = DEMO_PUZZLES.map((puzzle) => puzzle.cover.path);
    const storageKeys = DEMO_PUZZLES.flatMap((puzzle) =>
      puzzle.stems.map((stem) => stem.storageKey),
    );

    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(new Set(covers).size).toBe(covers.length);
    expect(new Set(storageKeys).size).toBe(storageKeys.length);
  });
});

describe("deterministic demo WAV generator", () => {
  it("writes exact-frame-count 44.1 kHz, 16-bit mono PCM", () => {
    const score = getDemoScore("ode-to-joy");
    const samples = synthesizeStem(score, "melody");
    const wav = encodeMonoPcm16Wav(samples);
    const header = parseWavHeader(wav);

    expect(samples).toHaveLength(DEMO_FRAME_COUNT);
    expect(header).toEqual({
      riff: "RIFF",
      wave: "WAVE",
      audioFormat: 1,
      channels: DEMO_CHANNELS,
      sampleRate: DEMO_SAMPLE_RATE,
      byteRate: 88_200,
      blockAlign: 2,
      bitsPerSample: DEMO_BITS_PER_SAMPLE,
      dataBytes: DEMO_FRAME_COUNT * 2,
      frameCount: DEMO_FRAME_COUNT,
      durationSeconds: DEMO_DURATION_SECONDS,
    });
    expect(wav).toHaveLength(44 + DEMO_FRAME_COUNT * 2);
  });

  it("produces byte-identical audio for the same score and role", () => {
    const score = getDemoScore("frere-jacques");
    const first = encodeMonoPcm16Wav(synthesizeStem(score, "percussion"));
    const second = encodeMonoPcm16Wav(synthesizeStem(score, "percussion"));
    const hash = (value: Buffer) =>
      createHash("sha256").update(value).digest("hex");

    expect(hash(first)).toBe(hash(second));
  });

  it("creates bounded waveform preview metadata", () => {
    const score = getDemoScore("twinkle-twinkle-little-star");
    const peaks = createWaveformPeaks(synthesizeStem(score, "counter"), 32);

    expect(peaks).toHaveLength(32);
    expect(Math.max(...peaks)).toBeGreaterThan(0.1);
    expect(peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true);
  });
});
