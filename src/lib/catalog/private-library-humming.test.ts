import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hummingReceiptSchema, verifyHummedRecreation } from "@/lib/catalog/private-library-humming";

const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const expected = { videoId: "0J2QdDbelmY", backingArtifactFingerprint: "a".repeat(64), toolSha256: "b".repeat(64), analysisSha256: "c".repeat(64) };
const melody = JSON.stringify([{ start: 1, end: 5, pitch: 69 }]);
const wav = Buffer.alloc(44 + 1_058_400 * 6);
wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(44_100, 24); wav.writeUInt32LE(44_100 * 6, 28); wav.writeUInt16LE(6, 32);
wav.writeUInt16LE(24, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let frame = 0; frame < 1_058_400; frame++) {
  const sample = Math.round(Math.sin(frame * 2 * Math.PI * 440 / 44_100) * 500_000);
  wav.writeIntLE(sample, 44 + frame * 6, 3); wav.writeIntLE(sample, 47 + frame * 6, 3);
}
const receipt = {
  renderer: "musicue-hummed-arrangement-v1", containsSourceAudio: false, ...expected,
  librosaVersion: "0.10.2.post1", commonGain: 1, melodySha256: hash(melody), noteCount: 1, melodySeconds: 4,
  outputs: ["bass", "lead"].map((role, index) => ({
    slot: index + 1, role, label: role === "lead" ? "Hummed melody" : "Bass",
    fileName: `0${index + 1}-${role}.wav`, bytes: wav.length, sha256: hash(wav), rmsDbfs: -24, peak: .1,
  })),
};
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "musicue-humming-"));
  await writeFile(path.join(directory, "receipt.json"), JSON.stringify(receipt));
  await writeFile(path.join(directory, "melody.json"), melody);
  for (const output of receipt.outputs) await writeFile(path.join(directory, output.fileName), wav);
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

describe("reconstructed humming release boundary", () => {
  it("accepts source-bound rebuilt audio with the hummed melody last", async () => {
    const result = await verifyHummedRecreation(directory, expected);
    expect(result.stems.map((stem) => stem.label)).toEqual(["Bass", "Hummed melody"]);
    expect(result.stems.every((stem) => stem.durationMs === 24_000)).toBe(true);
  });
  it("rejects original audio, spoken vocals, and reordered cues", () => {
    expect(hummingReceiptSchema.safeParse({ ...receipt, containsSourceAudio: true }).success).toBe(false);
    expect(hummingReceiptSchema.safeParse({ ...receipt, outputs: receipt.outputs.map((item) => ({ ...item, label: "Vocals" })) }).success).toBe(false);
    expect(hummingReceiptSchema.safeParse({ ...receipt, outputs: [...receipt.outputs].reverse() }).success).toBe(false);
  });
  it("refuses stale backing and melody analysis provenance", async () => {
    await expect(verifyHummedRecreation(directory, { ...expected, backingArtifactFingerprint: "d".repeat(64) })).rejects.toThrow("provenance");
    await expect(verifyHummedRecreation(directory, { ...expected, analysisSha256: "d".repeat(64) })).rejects.toThrow("provenance");
  });
  it("refuses changed audio even if its WAV headers still look valid", async () => {
    const tampered = Buffer.from(wav);
    tampered[100] ^= 1;
    await writeFile(path.join(directory, receipt.outputs[0]!.fileName), tampered);
    await expect(verifyHummedRecreation(directory, expected)).rejects.toThrow("WAV failed verification");
  });
});
