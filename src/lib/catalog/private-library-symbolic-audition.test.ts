import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  buildSymbolicAuditionPage,
  mixProgressiveStereoPcm24,
  parseSymbolicAuditionArguments,
  symbolicAuditionReceiptSchema,
} from "@/lib/catalog/private-library-symbolic-audition";

const VIDEO_ID = "dQw4w9WgXcQ";
const HASH = "a".repeat(64);

function writePcm24(payload: Buffer, offset: number, value: number): void {
  const unsigned = value < 0 ? value + 0x1_00_00_00 : value;
  payload[offset] = unsigned & 0xff;
  payload[offset + 1] = (unsigned >>> 8) & 0xff;
  payload[offset + 2] = (unsigned >>> 16) & 0xff;
}

function pcm24Wav(samples: readonly number[], sampleRate = 8_000): Buffer {
  if (samples.length % 2 !== 0) throw new Error("Test audio must be stereo.");
  const dataBytes = samples.length * 3;
  const payload = Buffer.alloc(44 + dataBytes);
  payload.write("RIFF", 0, "ascii");
  payload.writeUInt32LE(36 + dataBytes, 4);
  payload.write("WAVEfmt ", 8, "ascii");
  payload.writeUInt32LE(16, 16);
  payload.writeUInt16LE(1, 20);
  payload.writeUInt16LE(2, 22);
  payload.writeUInt32LE(sampleRate, 24);
  payload.writeUInt32LE(sampleRate * 6, 28);
  payload.writeUInt16LE(6, 32);
  payload.writeUInt16LE(24, 34);
  payload.write("data", 36, "ascii");
  payload.writeUInt32LE(dataBytes, 40);
  samples.forEach((sample, index) => writePcm24(payload, 44 + index * 3, sample));
  return payload;
}

function readSamples(payload: Buffer): number[] {
  const samples: number[] = [];
  for (let offset = 44; offset < payload.length; offset += 3) {
    const unsigned = payload[offset]! | (payload[offset + 1]! << 8) | (payload[offset + 2]! << 16);
    samples.push(unsigned & 0x80_00_00 ? unsigned - 0x1_00_00_00 : unsigned);
  }
  return samples;
}

describe("symbolic progressive audition", () => {
  it("parses a safe isolated hybrid audition by default", () => {
    expect(parseSymbolicAuditionArguments(["--video-id", VIDEO_ID])).toEqual({
      help: false,
      videoId: VIDEO_ID,
      profile: "hybrid",
      inventoryPath: "var/private-library/inventory.v1.json",
      checkpointRoot: "var/media/private/checkpoints",
      mediaRoot: "var/media",
      recreationRoot: "var/private-library/recreations",
      outputRoot: "var/private-library/auditions",
    });
    expect(() => parseSymbolicAuditionArguments([])).toThrow(/video-id/u);
    expect(() => parseSymbolicAuditionArguments([
      "--video-id", VIDEO_ID,
      "--publish", "yes",
    ])).toThrow(/Unknown audition option/u);
  });

  it("creates deterministic cumulative PCM prefixes without rescaling", () => {
    const first = pcm24Wav([100, -100, 250, -250]);
    const second = pcm24Wav([25, 50, -100, 200]);
    const mixes = mixProgressiveStereoPcm24([first, second]);
    const repeated = mixProgressiveStereoPcm24([first, second]);

    expect(readSamples(mixes[0]!.payload)).toEqual([100, -100, 250, -250]);
    expect(readSamples(mixes[1]!.payload)).toEqual([125, -50, 150, -50]);
    expect(createHash("sha256").update(mixes[1]!.payload).digest("hex"))
      .toBe(createHash("sha256").update(repeated[1]!.payload).digest("hex"));
  });

  it("fails closed for clipping, incompatible framing, or the wrong required duration", () => {
    expect(() => mixProgressiveStereoPcm24([
      pcm24Wav([8_388_607, 0]),
      pcm24Wav([1, 0]),
    ])).toThrow(/clips/u);
    expect(() => mixProgressiveStereoPcm24([
      pcm24Wav([1, 2]),
      pcm24Wav([1, 2], 44_100),
    ])).toThrow(/identical sample rates/u);
    expect(() => mixProgressiveStereoPcm24(
      [pcm24Wav([1, 2])],
      { sampleRate: 44_100, frameCount: 1_058_400 },
    )).toThrow(/identical sample rates/u);

    const wrongWidth = pcm24Wav([1, 2]);
    wrongWidth.writeUInt16LE(16, 34);
    expect(() => mixProgressiveStereoPcm24([wrongWidth])).toThrow(/24-bit PCM/u);
  });

  it("builds a self-contained page with one playable control per prefix", () => {
    const page = buildSymbolicAuditionPage({
      videoId: VIDEO_ID,
      fingerprint: HASH,
      mixes: [
        { ordinal: 1, path: "mixes/01-drums.wav", revealedLabels: ["Drums"] },
        { ordinal: 2, path: "mixes/02-through-bass.wav", revealedLabels: ["Drums", "Bass"] },
      ],
    });
    expect(page.match(/<audio /gu)).toHaveLength(2);
    expect(page).toContain("mixes/02-through-bass.wav");
    expect(page).toContain("does not approve, publish, upload, or change any database record");
    expect(page).toContain(HASH);
  });

  it("rejects a receipt whose mixes are not the exact revealed prefixes", () => {
    const stems = [
      { ordinal: 1, role: "drums", label: "Drums", path: "rendered/01-drums.wav", bytes: 10, sha256: HASH },
      { ordinal: 2, role: "bass", label: "Bass", path: "rendered/02-bass.wav", bytes: 10, sha256: HASH },
    ];
    const base = {
      schemaVersion: 1,
      status: "COMPLETE",
      generator: "musicue-progressive-audition",
      generatorVersion: 1,
      createdAt: "2026-09-08T12:00:00.000Z",
      youtubeVideoId: VIDEO_ID,
      auditionFingerprint: HASH,
      recreation: {
        profile: "hybrid",
        execution: "HYBRID",
        inputFingerprint: HASH,
        artifactDirectory: "var/private-library/recreations/hybrid/dQw4w9WgXcQ",
        artifactHashes: {
          orchestration: HASH,
          runnerReceipt: HASH,
          midi: HASH,
          renderReceipt: HASH,
        },
        stems,
      },
      audio: {
        sampleRate: 44_100,
        channels: 2,
        bitsPerSample: 24,
        frameCount: 1_058_400,
        durationMs: 24_000,
        mixing: "integer-pcm-prefix-sum-no-clipping-v1",
      },
      mixes: [
        { ordinal: 1, revealedRoles: ["drums"], path: "mixes/01-drums.wav", bytes: 10, sha256: HASH, peak: 0.1 },
        { ordinal: 2, revealedRoles: ["bass"], path: "mixes/02-through-bass.wav", bytes: 10, sha256: HASH, peak: 0.2 },
      ],
      page: { path: "index.html", bytes: 10, sha256: HASH },
      review: {
        required: true,
        decisionRecorded: false,
        instruction: "Listen to every mix.",
      },
    };
    expect(symbolicAuditionReceiptSchema.safeParse(base).success).toBe(false);
    expect(symbolicAuditionReceiptSchema.safeParse({
      ...base,
      mixes: [
        base.mixes[0],
        { ...base.mixes[1], revealedRoles: ["drums", "bass"] },
      ],
    }).success).toBe(true);
  });
});
