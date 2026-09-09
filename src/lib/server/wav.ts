import "server-only";

import { createHash } from "node:crypto";

export type WavMetadata = {
  bytes: number;
  checksumSha256: string;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  frameCount: number;
  durationMs: number;
  waveformPeaks: number[];
};

const WAVEFORM_BINS = 120;

function pcmAmplitude(view: DataView, offset: number, bitsPerSample: number): number {
  if (bitsPerSample === 8) return Math.abs((view.getUint8(offset) - 128) / 128);
  if (bitsPerSample === 16) return Math.abs(view.getInt16(offset, true) / 32_768);
  if (bitsPerSample === 24) {
    const value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
    const signed = value & 0x80_00_00 ? value - 0x1_00_00_00 : value;
    return Math.abs(signed / 8_388_608);
  }
  return Math.abs(view.getInt32(offset, true) / 2_147_483_648);
}

function waveformPeaks(
  view: DataView,
  dataOffset: number,
  frameCount: number,
  channels: number,
  bitsPerSample: number,
): number[] {
  const bytesPerSample = bitsPerSample / 8;
  const bytesPerFrame = channels * bytesPerSample;
  const binCount = Math.min(WAVEFORM_BINS, frameCount);
  const peaks = Array.from({ length: binCount }, () => 0);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const bin = Math.min(binCount - 1, Math.floor((frame * binCount) / frameCount));
    for (let channel = 0; channel < channels; channel += 1) {
      const amplitude = pcmAmplitude(
        view,
        dataOffset + frame * bytesPerFrame + channel * bytesPerSample,
        bitsPerSample,
      );
      peaks[bin] = Math.max(peaks[bin], amplitude);
    }
  }
  return peaks.map((peak) => Math.round(peak * 10_000) / 10_000);
}

export function inspectPcmWav(bytes: Uint8Array): WavMetadata {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  if (bytes.byteLength < 44 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WAVE") {
    throw new Error("File is not a RIFF/WAVE file");
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataBytes = 0;
  let audioDataOffset = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;
    if (dataOffset + size > bytes.byteLength) throw new Error("WAV chunk extends beyond the file");
    if (id === "fmt " && size >= 16) {
      audioFormat = view.getUint16(dataOffset, true);
      channels = view.getUint16(dataOffset + 2, true);
      sampleRate = view.getUint32(dataOffset + 4, true);
      bitsPerSample = view.getUint16(dataOffset + 14, true);
    } else if (id === "data") {
      dataBytes = size;
      audioDataOffset = dataOffset;
    }
    offset = dataOffset + size + (size % 2);
  }
  if (audioFormat !== 1 || !channels || !sampleRate || !bitsPerSample || !dataBytes) {
    throw new Error("WAV must contain uncompressed PCM fmt and data chunks");
  }
  if (![8, 16, 24, 32].includes(bitsPerSample)) {
    throw new Error("PCM WAV sample width must be 8, 16, 24, or 32 bits");
  }
  const bytesPerFrame = channels * (bitsPerSample / 8);
  if (!Number.isInteger(bytesPerFrame) || dataBytes % bytesPerFrame !== 0) {
    throw new Error("WAV data chunk does not contain a whole number of sample frames");
  }
  const frameCount = Math.floor(dataBytes / bytesPerFrame);
  return {
    bytes: bytes.byteLength,
    checksumSha256: createHash("sha256").update(bytes).digest("hex"),
    sampleRate,
    channels,
    bitsPerSample,
    frameCount,
    durationMs: Math.round((frameCount / sampleRate) * 1000),
    waveformPeaks: waveformPeaks(view, audioDataOffset, frameCount, channels, bitsPerSample),
  };
}
