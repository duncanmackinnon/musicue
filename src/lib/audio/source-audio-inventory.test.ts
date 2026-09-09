import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SourceAudioInventoryError,
  buildSourceAudioInventory,
  parseTerminalYouTubeId,
  selectDefaultExcerptStart,
  serializeSourceAudioInventory,
  writeSourceAudioInventoryAtomic,
} from "../../../scripts/lib/source-audio-inventory";

const temporaryDirectories: string[] = [];

const temporaryDirectory = async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "musicue-inventory-"));
  temporaryDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

const validFacts = {
  durationSeconds: 180.1234567,
  sampleRateHz: 48_000,
  channels: 2,
};

describe("parseTerminalYouTubeId", () => {
  it("accepts exactly one terminal bracketed video ID", () => {
    expect(parseTerminalYouTubeId("Artist - Song [abcDEF_1-23].mp3")).toBe(
      "abcDEF_1-23",
    );
    expect(parseTerminalYouTubeId("Artist [Official] [abcDEF_1-23].FLAC")).toBe(
      "abcDEF_1-23",
    );
  });

  it("rejects missing, non-terminal, malformed, and repeated IDs", () => {
    expect(parseTerminalYouTubeId("Artist - Song.mp3")).toBeNull();
    expect(parseTerminalYouTubeId("Artist [abcDEF_1-23] copy.mp3")).toBeNull();
    expect(parseTerminalYouTubeId("Artist [abcDEF_1-2].mp3")).toBeNull();
    expect(
      parseTerminalYouTubeId("Artist [abcDEF_1-23] [ABCdef_4-56].mp3"),
    ).toBeNull();
  });
});

describe("selectDefaultExcerptStart", () => {
  it("selects 35 percent and clamps short sources to a complete 24-second excerpt", () => {
    expect(selectDefaultExcerptStart(180.1234567)).toBe(63.043);
    expect(selectDefaultExcerptStart(25)).toBe(1);
    expect(selectDefaultExcerptStart(24)).toBe(0);
  });
});

describe("source audio inventory", () => {
  it("recursively inventories supported audio in deterministic path order", async () => {
    const sourceRoot = await temporaryDirectory();
    await writeFile(path.join(sourceRoot, "Zed [ABCdef_4-56].WAV"), "zed");
    await writeFile(path.join(sourceRoot, "notes.txt"), "not audio");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(path.join(sourceRoot, "nested")),
    );
    await writeFile(
      path.join(sourceRoot, "nested", "Alpha [abcDEF_1-23].mp3"),
      "alpha",
    );

    const inventory = await buildSourceAudioInventory({
      sourceRoot,
      displaySourceRoot: "var/source-audio/private",
      dependencies: { probeAudio: vi.fn().mockResolvedValue(validFacts) },
    });

    expect(inventory).toMatchObject({
      schemaVersion: 1,
      sourceRoot: "var/source-audio/private",
    });
    expect(inventory.entries.map((entry) => entry.source.relativePath)).toEqual([
      "nested/Alpha [abcDEF_1-23].mp3",
      "Zed [ABCdef_4-56].WAV",
    ]);
    expect(inventory.entries[0]).toMatchObject({
      youtubeVideoId: "abcDEF_1-23",
      source: {
        bytes: 5,
        extension: ".mp3",
        durationSeconds: 180.123457,
        sampleRateHz: 48_000,
        channels: 2,
        excerptStartSeconds: 63.043,
      },
      status: "AWAITING_METADATA",
    });
    expect(inventory.entries[0]).not.toHaveProperty("title");
    expect(inventory.entries[0]).not.toHaveProperty("artist");
    expect(inventory.entries[0]).not.toHaveProperty("releaseYear");
  });

  it("rejects missing IDs, short media, and unreadable audio together", async () => {
    const sourceRoot = await temporaryDirectory();
    await writeFile(path.join(sourceRoot, "Missing ID.mp3"), "missing");
    await writeFile(path.join(sourceRoot, "Short [abcDEF_1-23].mp3"), "short");
    await writeFile(path.join(sourceRoot, "Unreadable [ABCdef_4-56].wav"), "bad");

    const probeAudio = vi.fn(async (filePath: string) => {
      if (path.basename(filePath).startsWith("Unreadable")) {
        throw new Error("fixture cannot be decoded");
      }
      return { ...validFacts, durationSeconds: 12 };
    });

    const promise = buildSourceAudioInventory({
      sourceRoot,
      dependencies: { probeAudio },
    });
    await expect(promise).rejects.toBeInstanceOf(SourceAudioInventoryError);
    try {
      await promise;
    } catch (error) {
      expect((error as SourceAudioInventoryError).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "INVALID_VIDEO_ID" }),
          expect.objectContaining({ code: "TOO_SHORT" }),
          expect.objectContaining({ code: "UNREADABLE_AUDIO" }),
        ]),
      );
    }
  });

  it("rejects duplicate video IDs and duplicate file content", async () => {
    const sourceRoot = await temporaryDirectory();
    await writeFile(path.join(sourceRoot, "One [abcDEF_1-23].mp3"), "same");
    await writeFile(path.join(sourceRoot, "Two [abcDEF_1-23].wav"), "different");
    await writeFile(path.join(sourceRoot, "Three [ABCdef_4-56].flac"), "same");

    try {
      await buildSourceAudioInventory({
        sourceRoot,
        dependencies: { probeAudio: vi.fn().mockResolvedValue(validFacts) },
      });
      throw new Error("Expected inventory validation to fail.");
    } catch (error) {
      expect(error).toBeInstanceOf(SourceAudioInventoryError);
      const issues = (error as SourceAudioInventoryError).issues;
      expect(issues.filter((issue) => issue.code === "DUPLICATE_VIDEO_ID")).toHaveLength(
        2,
      );
      expect(issues.filter((issue) => issue.code === "DUPLICATE_HASH")).toHaveLength(2);
    }
  });

  it("writes deterministically and leaves no temporary file", async () => {
    const directory = await temporaryDirectory();
    const outputPath = path.join(directory, "library", "inventory.json");
    const inventory = {
      schemaVersion: 1 as const,
      sourceRoot: "var/source-audio/private",
      entries: [],
    };

    await expect(writeSourceAudioInventoryAtomic(outputPath, inventory)).resolves.toBe(
      "written",
    );
    const firstBody = await readFile(outputPath, "utf8");
    await expect(writeSourceAudioInventoryAtomic(outputPath, inventory)).resolves.toBe(
      "unchanged",
    );
    expect(await readFile(outputPath, "utf8")).toBe(firstBody);
    expect(firstBody).toBe(serializeSourceAudioInventory(inventory));
    expect(await readdir(path.dirname(outputPath))).toEqual(["inventory.json"]);
  });
});
