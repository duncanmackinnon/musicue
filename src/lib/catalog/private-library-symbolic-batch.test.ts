import { describe, expect, it, vi } from "vitest";

import {
  SYMBOLIC_BATCH_MAXIMUM_ERROR_CHARACTERS,
  boundedSymbolicBatchError,
  parseSymbolicRecreationBatchArguments,
  runSymbolicRecreationBatch,
  selectSymbolicRecreationBatchVideoIds,
  type SymbolicRecreationBatchRunResult,
} from "@/lib/catalog/private-library-symbolic-batch";

const IDS = ["00000000000", "AAAAAAAAAAA", "zzzzzzzzzzz"] as const;

function inventory() {
  return {
    schemaVersion: 1,
    sourceRoot: "sources",
    entries: IDS.map((youtubeVideoId, index) => ({
      youtubeVideoId,
      source: {
        relativePath: `${index}.mp3`,
        sha256: String(index + 1).repeat(64),
        bytes: index + 1,
        extension: ".mp3",
        durationSeconds: 100,
        sampleRateHz: 44_100,
        channels: 2,
        excerptStartSeconds: 10,
      },
      status: "AWAITING_METADATA",
    })),
  };
}

function hybrid(
  videoId: string,
  execution: "HYBRID" | "SMALL_FALLBACK" = "HYBRID",
): SymbolicRecreationBatchRunResult {
  return {
    status: "created",
    destination: `out/${videoId}`,
    execution,
    fallbackReason: execution === "SMALL_FALLBACK" ? "Medium unavailable" : null,
  };
}

describe("symbolic recreation batch", () => {
  it("requires an explicit selection and pins the batch to hybrid", () => {
    vi.stubEnv("MUSICUE_RECREATION_PROFILE", "small");
    expect(() => parseSymbolicRecreationBatchArguments([])).toThrow(
      "Choose exactly one selection mode",
    );
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--video-id", IDS[0],
    ])).toThrow("Choose exactly one selection mode");
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--profile", "small",
    ])).toThrow("always uses the hybrid profile");
    expect(parseSymbolicRecreationBatchArguments([
      "--all", "--limit", "2", "--beam-size", "3",
      "--report-root", "var\\private-library\\test-runs",
    ])).toMatchObject({
      all: true,
      limit: 2,
      reportRoot: "var/private-library/test-runs",
      recreation: {
        settings: {
          profile: "hybrid",
          baseline: { beamSize: 3 },
          refinement: { beamSize: 3 },
        },
      },
    });
    vi.unstubAllEnvs();
  });

  it("validates exact IDs, duplicate flags, and positive safe limits", () => {
    expect(() => parseSymbolicRecreationBatchArguments([
      "--video-id", "short",
    ])).toThrow();
    expect(() => parseSymbolicRecreationBatchArguments([
      "--video-id", IDS[0], "--video-id", IDS[0],
    ])).toThrow("each --video-id at most once");
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--limit", "0",
    ])).toThrow();
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--inventory", "one.json", "--inventory", "two.json",
    ])).toThrow("Pass --inventory at most once");
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--report-root", "../outside",
    ])).toThrow("safe project-relative path under var");
    expect(() => parseSymbolicRecreationBatchArguments([
      "--all", "--report-root", "C:\\outside",
    ])).toThrow("safe project-relative path under var");
  });

  it("selects in deterministic ID order and applies the limit after filtering", () => {
    expect(selectSymbolicRecreationBatchVideoIds(inventory(), {
      all: true,
      videoIds: [],
      limit: 2,
    })).toEqual(IDS.slice(0, 2));
    expect(selectSymbolicRecreationBatchVideoIds(inventory(), {
      all: false,
      videoIds: [IDS[2], IDS[0]],
      limit: undefined,
    })).toEqual([IDS[0], IDS[2]]);
    expect(() => selectSymbolicRecreationBatchVideoIds(inventory(), {
      all: false,
      videoIds: ["dQw4w9WgXcQ"],
      limit: undefined,
    })).toThrow("not in the inventory");
  });

  it("uses one worker, continues after failures, and accounts every terminal state", async () => {
    const arguments_ = parseSymbolicRecreationBatchArguments(["--all"]);
    let active = 0;
    let maximumActive = 0;
    const observed: string[] = [];
    const runRecreation = vi.fn(async ({ videoId }: { videoId?: string }) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await Promise.resolve();
      active -= 1;
      observed.push(videoId!);
      if (videoId === IDS[1]) throw new Error("fixture failure");
      return hybrid(videoId!, videoId === IDS[2] ? "SMALL_FALLBACK" : "HYBRID");
    });
    const progress: string[] = [];
    const result = await runSymbolicRecreationBatch(arguments_, {
      readInventory: async () => inventory(),
      runRecreation,
      onProgress: (event) => progress.push(event.type),
    }, "C:/fixture");

    expect(maximumActive).toBe(1);
    expect(observed).toEqual(IDS);
    expect(result).toMatchObject({
      selected: 3,
      processed: 3,
      pending: 0,
      interrupted: false,
      counts: { HYBRID: 1, SMALL_FALLBACK: 1, FAILED: 1 },
    });
    expect(result.items.map((item) => item.status))
      .toEqual(["HYBRID", "FAILED", "SMALL_FALLBACK"]);
    expect(result.items[1]).toMatchObject({
      detail: "fixture failure",
      failureReason: "fixture failure",
    });
    expect(result.items[0]?.failureReason).toBeNull();
    expect(progress).toEqual([
      "started", "terminal", "started", "terminal", "started", "terminal",
    ]);
  });

  it("stops between songs and can restart with the same deterministic selection", async () => {
    const arguments_ = parseSymbolicRecreationBatchArguments(["--all"]);
    const controller = new AbortController();
    const firstPass: string[] = [];
    const interrupted = await runSymbolicRecreationBatch(arguments_, {
      readInventory: async () => inventory(),
      signal: controller.signal,
      runRecreation: async ({ videoId }) => {
        firstPass.push(videoId!);
        controller.abort();
        return hybrid(videoId!);
      },
    });
    expect(firstPass).toEqual([IDS[0]]);
    expect(interrupted).toMatchObject({
      processed: 1,
      pending: 2,
      interrupted: true,
    });

    const restarted: string[] = [];
    const resumed = await runSymbolicRecreationBatch(arguments_, {
      readInventory: async () => inventory(),
      runRecreation: async ({ videoId }) => {
        restarted.push(videoId!);
        return { ...hybrid(videoId!), status: videoId === IDS[0] ? "resumed" : "created" };
      },
    });
    expect(restarted).toEqual(IDS);
    expect(resumed.counts).toEqual({ HYBRID: 3, SMALL_FALLBACK: 0, FAILED: 0 });
    expect(resumed.items[0]?.disposition).toBe("resumed");
  });

  it("bounds and sanitizes failure output", () => {
    const result = boundedSymbolicBatchError(
      new Error(`begin\n${"x".repeat(5_000)}\u0000end`),
    );
    expect(result.length).toBe(SYMBOLIC_BATCH_MAXIMUM_ERROR_CHARACTERS);
    expect(result).toContain("begin");
    expect(result).toContain("[bounded]");
    expect(result).toContain("end");
    expect(result).not.toContain("\n");
    expect(result).not.toContain("\u0000");
  });
});
