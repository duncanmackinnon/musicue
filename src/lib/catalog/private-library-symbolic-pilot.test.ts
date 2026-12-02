import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  SYMBOLIC_PILOT_FRAME_COUNT,
  buildFfmpegExcerptInvocation,
  buildSymbolicRunnerInvocation,
  parseSymbolicPilotArguments,
  runSymbolicPilot,
  symbolicPilotInputFingerprint,
  type ProcessInvocation,
  type SymbolicPilotSettings,
} from "@/lib/catalog/private-library-symbolic-pilot";

const VIDEO_ID = "dQw4w9WgXcQ";

function exactExcerptWav(): Buffer {
  const dataBytes = SYMBOLIC_PILOT_FRAME_COUNT * 4;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44_100, 24);
  wav.writeUInt32LE(44_100 * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

function minimalMultitrackMidi(): Buffer {
  return Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 1, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
  ]);
}

async function fixtureProject(): Promise<{
  root: string;
  source: Buffer;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-symbolic-node-"));
  const source = Buffer.from("private source fixture");
  await mkdir(path.join(root, "sources"));
  await writeFile(path.join(root, "sources", `track [${VIDEO_ID}].mp3`), source);
  await writeFile(path.join(root, "inventory.json"), JSON.stringify({
    schemaVersion: 1,
    sourceRoot: "sources",
    entries: [{
      youtubeVideoId: VIDEO_ID,
      source: {
        relativePath: `track [${VIDEO_ID}].mp3`,
        sha256: createHash("sha256").update(source).digest("hex"),
        bytes: source.length,
        extension: ".mp3",
        durationSeconds: 100,
        sampleRateHz: 44_100,
        channels: 2,
        excerptStartSeconds: 35,
      },
      status: "AWAITING_METADATA",
    }],
  }));
  return { root, source };
}

function fakeSuccessfulProcesses(invocations: ProcessInvocation[]) {
  const wav = exactExcerptWav();
  const midi = minimalMultitrackMidi();
  return vi.fn(async (invocation: ProcessInvocation) => {
    invocations.push(invocation);
    if (invocation.command === "fake-ffmpeg") {
      await writeFile(invocation.args.at(-1)!, wav);
    } else {
      const inputPath = invocation.args[0];
      const outputPath = invocation.args[1];
      await mkdir(outputPath);
      await writeFile(path.join(outputPath, "transcription.mid"), midi);
      await writeFile(path.join(outputPath, "receipt.json"), JSON.stringify({
        schema_version: 1,
        status: "complete",
        created_at: "2026-08-12T01:00:00Z",
        input: {
          path: inputPath,
          bytes: wav.length,
          sha256: createHash("sha256").update(wav).digest("hex"),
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
          torch: "2.8.0",
          huggingface_hub: "0.34.0",
        },
        output: {
          path: "transcription.mid",
          bytes: midi.length,
          sha256: createHash("sha256").update(midi).digest("hex"),
          midi_format: 1,
          track_count: 2,
        },
      }));
    }
    return { stdout: "", stderr: "" };
  });
}

describe("private-library symbolic pilot", () => {
  it("requires exactly one valid inventoried video ID", () => {
    expect(() => parseSymbolicPilotArguments([])).toThrow("exactly one");
    expect(() => parseSymbolicPilotArguments([
      "--video-id", VIDEO_ID,
      "--video-id", "M7lc1UVf-VE",
    ])).toThrow("exactly one");
    expect(parseSymbolicPilotArguments([
      "--", "--video-id", VIDEO_ID, "--model", "large",
    ])).toMatchObject({ videoId: VIDEO_ID, model: "large" });
  });

  it("binds source, exact excerpt, and every material transcription setting", () => {
    const settings: SymbolicPilotSettings = {
      pipelineVersion: 1,
      durationSeconds: 24,
      sampleRateHz: 44_100,
      channels: 2,
      bitsPerSample: 16,
      model: "small",
      device: "cuda",
    };
    const base = symbolicPilotInputFingerprint({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 35,
      settings,
    });
    expect(base).toMatch(/^[a-f\d]{64}$/u);
    expect(symbolicPilotInputFingerprint({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 35.001,
      settings,
    })).not.toBe(base);
    expect(symbolicPilotInputFingerprint({
      youtubeVideoId: VIDEO_ID,
      sourceSha256: "a".repeat(64),
      excerptStartSeconds: 35,
      settings: { ...settings, model: "large" },
    })).not.toBe(base);
  });

  it("builds exact-duration ffmpeg and local runner invocations", () => {
    const projectRoot = path.resolve("fixture-project");
    expect(buildFfmpegExcerptInvocation({
      command: "ffmpeg",
      sourcePath: "source.mp3",
      outputPath: "excerpt.wav",
      excerptStartSeconds: 35,
    }).args.join(" ")).toContain(`atrim=end_sample=${SYMBOLIC_PILOT_FRAME_COUNT}`);
    expect(buildSymbolicRunnerInvocation({
      projectRoot,
      inputPath: "input.wav",
      outputPath: "output",
      model: "small",
      device: "cuda",
      runnerCommand: "musicue-transcribe",
    })).toEqual({
      command: "musicue-transcribe",
      args: ["input.wav", "output", "--model", "small", "--device", "cuda"],
      cwd: projectRoot,
    });
  });

  it("promotes only a complete bound result and resumes without invoking tools", async () => {
    const fixture = await fixtureProject();
    const invocations: ProcessInvocation[] = [];
    const runProcess = fakeSuccessfulProcesses(invocations);
    const options = {
      help: false,
      videoId: VIDEO_ID,
      inventoryPath: "inventory.json",
      outputRoot: "pilots",
      model: "small" as const,
      device: "cuda",
      ffmpegCommand: "fake-ffmpeg",
      runnerCommand: "fake-runner",
      projectRoot: fixture.root,
    };

    await expect(runSymbolicPilot(options, { runProcess })).resolves.toMatchObject({
      status: "created",
      manifest: { youtubeVideoId: VIDEO_ID, status: "COMPLETE" },
    });
    expect(invocations.map((invocation) => invocation.command))
      .toEqual(["fake-ffmpeg", "fake-runner"]);
    expect((await readdir(path.join(fixture.root, "pilots", VIDEO_ID))).sort())
      .toEqual(["orchestration.json", "receipt.json", "transcription.mid"]);

    await expect(runSymbolicPilot(options, { runProcess })).resolves.toMatchObject({
      status: "resumed",
    });
    expect(runProcess).toHaveBeenCalledTimes(2);
  });

  it("explains gated-model access and leaves no promoted or staging output", async () => {
    const fixture = await fixtureProject();
    const wav = exactExcerptWav();
    const runProcess = vi.fn(async (invocation: ProcessInvocation) => {
      if (invocation.command === "fake-ffmpeg") {
        await writeFile(invocation.args.at(-1)!, wav);
        return { stdout: "", stderr: "" };
      }
      throw new Error("403: gated Hugging Face model; set HF_TOKEN");
    });
    await expect(runSymbolicPilot({
      help: false,
      videoId: VIDEO_ID,
      inventoryPath: "inventory.json",
      outputRoot: "pilots",
      model: "small",
      device: "cuda",
      ffmpegCommand: "fake-ffmpeg",
      runnerCommand: "fake-runner",
      projectRoot: fixture.root,
    }, { runProcess })).rejects.toThrow("pnpm symbolic:auth");
    expect(await readdir(path.join(fixture.root, "pilots"))).toEqual([]);
  });
});
