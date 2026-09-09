// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  finishPrivateLibraryFromCli,
  parseFinishPrivateLibraryArguments,
  partitionRecreationFailures,
  type FinishPrivateLibraryDependencies,
} from "../../../scripts/finish-private-library";
import type { SymbolicRecreationBatchSummary } from "@/lib/catalog/private-library-symbolic-batch";

const FIRST_ID = "00000000000";
const REVIEW_ID = "AAAAAAAAAAA";
const FAILED_ID = "zzzzzzzzzzz";

function batch(): SymbolicRecreationBatchSummary {
  return {
    selected: 3,
    processed: 3,
    pending: 0,
    interrupted: false,
    counts: { HYBRID: 1, SMALL_FALLBACK: 0, FAILED: 2 },
    items: [
      {
        videoId: FIRST_ID,
        status: "HYBRID",
        disposition: "resumed",
        destination: `out/${FIRST_ID}`,
        detail: null,
        failureReason: null,
      },
      {
        videoId: REVIEW_ID,
        status: "FAILED",
        disposition: null,
        destination: null,
        detail: "MIDI role classification needs review.",
        failureReason: "MIDI role classification needs review. Saved a private package.",
      },
      {
        videoId: FAILED_ID,
        status: "FAILED",
        disposition: null,
        destination: null,
        detail: "runner failed",
        failureReason: "runner failed\nwith details",
      },
    ],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("one-command private-library finisher", () => {
  it("uses safe resumable defaults and forwards only bounded recreation tuning", () => {
    expect(parseFinishPrivateLibraryArguments([])).toEqual({
      help: false,
      refreshMetadata: true,
      setupTools: true,
      repairTools: false,
      prepareAuditions: true,
      batchArguments: ["--all"],
    });
    expect(parseFinishPrivateLibraryArguments([
      "--skip-metadata",
      "--repair-tools",
      "--skip-auditions",
      "--limit",
      "5",
      "--device",
      "cuda:0",
    ])).toMatchObject({
      refreshMetadata: false,
      repairTools: true,
      prepareAuditions: false,
      batchArguments: ["--all", "--limit", "5", "--device", "cuda:0"],
    });
    expect(() => parseFinishPrivateLibraryArguments(["--video-id", FIRST_ID]))
      .toThrow("Unknown library-finisher option");
    expect(() => parseFinishPrivateLibraryArguments(["--limit", "1", "--limit", "2"]))
      .toThrow("at most once");
    expect(() => parseFinishPrivateLibraryArguments([
      "--skip-tool-setup",
      "--repair-tools",
    ])).toThrow("cannot be combined");
  });

  it("separates expected human classification work from automatic failures", () => {
    expect(partitionRecreationFailures(batch())).toEqual({
      classificationReviewVideoIds: [REVIEW_ID],
      automaticFailures: [{
        stage: "RECREATION",
        label: FAILED_ID,
        message: "runner failed with details",
      }],
    });
  });

  it("installs missing rescue tools, resumes the whole batch, and builds both queues", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const ready = new Set<string>();
    const runPowerShellSetup = vi.fn(async (scriptPath: string) => {
      if (scriptPath.endsWith("setup-omnizart-rescue.ps1")) ready.add("omnizart");
      if (scriptPath.endsWith("setup-basic-pitch-vocal-rescue.ps1")) ready.add("basic-pitch");
      if (scriptPath.endsWith("setup-renderer.ps1")) ready.add("renderer");
    });
    const recreateBatch = vi.fn<
      (arguments_: readonly string[]) => Promise<SymbolicRecreationBatchSummary>
    >(async () => batch());
    const dependencies = {
      fileIsReady: vi.fn(async (filePath: string) => {
        if (filePath.includes(".venv-omnizart")) return ready.has("omnizart");
        if (filePath.includes(".venv-basic-pitch")) return ready.has("basic-pitch");
        return ready.has("renderer");
      }),
      runPowerShellSetup,
      status: vi.fn(async () => ({
        inventory: { files: 3 },
        youtubeEvidence: { boundToInventory: true, available: 3 },
      })),
      hydrateYouTube: vi.fn(async () => undefined),
      suggestIdentities: vi.fn(async () => undefined),
      hydrateReleaseEvidence: vi.fn(async () => undefined),
      approveExact: vi.fn(async () => undefined),
      recreateBatch,
      preparePendingReview: vi.fn(async () => ({
        pagePath: "var/reviews/catalogue.html",
        model: { items: [{ videoId: REVIEW_ID }] },
      })),
      prepareApprovedAuditions: vi.fn(async () => ({
        approvedCount: 1,
        entries: [],
        skipped: [],
        failures: [],
        indexPath: "var/auditions/index.html",
      })),
    } as unknown as FinishPrivateLibraryDependencies;

    const result = await finishPrivateLibraryFromCli([], dependencies);

    expect(runPowerShellSetup).toHaveBeenCalledTimes(3);
    expect(dependencies.hydrateYouTube).not.toHaveBeenCalled();
    expect(dependencies.suggestIdentities).toHaveBeenCalledOnce();
    expect(dependencies.hydrateReleaseEvidence).toHaveBeenCalledOnce();
    expect(dependencies.approveExact).toHaveBeenCalledOnce();
    expect(recreateBatch).toHaveBeenCalledOnce();
    const passedArguments = recreateBatch.mock.calls[0]?.[0] ?? [];
    expect(passedArguments).toEqual(expect.arrayContaining([
      "--all",
      "--percussion-rescue-python",
      expect.stringContaining(".venv-omnizart"),
      "--vocal-rescue-python",
      expect.stringContaining(".venv-basic-pitch"),
    ]));
    expect(result).toMatchObject({
      classificationReviewVideoIds: [REVIEW_ID],
      pendingCatalogueReviewCount: 1,
      interrupted: false,
      automaticFailures: [{ stage: "RECREATION", label: FAILED_ID }],
    });
  });
});
