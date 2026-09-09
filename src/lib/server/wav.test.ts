import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { encodeMonoPcm16Wav, synthesizeStem } from "../../../scripts/generate-demo-audio";
import { getDemoScore } from "@/data/demo-scores";
import { inspectPcmWav } from "@/lib/server/wav";

describe("PCM WAV inspection", () => {
  it("validates generated stems and derives checksums and waveform peaks", () => {
    const wav = encodeMonoPcm16Wav(synthesizeStem(getDemoScore("ode-to-joy"), "melody"));
    const metadata = inspectPcmWav(wav);

    expect(metadata).toMatchObject({
      sampleRate: 44_100,
      channels: 1,
      bitsPerSample: 16,
      frameCount: 1_058_400,
      durationMs: 24_000,
    });
    expect(metadata.checksumSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(metadata.waveformPeaks).toHaveLength(120);
    expect(Math.max(...metadata.waveformPeaks)).toBeGreaterThan(0);
    expect(metadata.waveformPeaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true);
  });

  it("rejects corrupt and incomplete WAV data", () => {
    expect(() => inspectPcmWav(new Uint8Array([1, 2, 3]))).toThrow(/RIFF\/WAVE/u);

    const valid = encodeMonoPcm16Wav(new Float32Array([0.25, -0.25]));
    const corrupt = valid.subarray(0, valid.length - 1);
    expect(() => inspectPcmWav(corrupt)).toThrow(/extends beyond/u);
  });
});
