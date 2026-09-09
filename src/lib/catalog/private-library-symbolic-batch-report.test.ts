import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createSymbolicBatchRunReporter,
  type DurableSymbolicBatchRunReport,
} from "@/lib/catalog/private-library-symbolic-batch-report";
import {
  parseSymbolicRecreationBatchArguments,
  type SymbolicRecreationBatchItem,
  type SymbolicRecreationBatchSummary,
} from "@/lib/catalog/private-library-symbolic-batch";

const roots: string[] = [];
const VIDEO_ID = "00000000000";
const SECOND_VIDEO_ID = "AAAAAAAAAAA";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-batch-report-"));
  roots.push(root);
  return root;
}

function clock(...timestamps: string[]): () => Date {
  let index = 0;
  return () => {
    const timestamp = timestamps[index];
    if (!timestamp) throw new Error("The test clock was exhausted.");
    index += 1;
    return new Date(timestamp);
  };
}

function item(
  videoId: string,
  overrides: Partial<SymbolicRecreationBatchItem> = {},
): SymbolicRecreationBatchItem {
  return {
    videoId,
    status: "HYBRID",
    disposition: "created",
    destination: `output/${videoId}`,
    detail: null,
    failureReason: null,
    ...overrides,
  };
}

function summary(
  items: SymbolicRecreationBatchItem[],
  interrupted = false,
): SymbolicRecreationBatchSummary {
  return {
    selected: 2,
    processed: items.length,
    pending: 2 - items.length,
    interrupted,
    counts: {
      HYBRID: items.filter((entry) => entry.status === "HYBRID").length,
      SMALL_FALLBACK: items.filter((entry) => entry.status === "SMALL_FALLBACK").length,
      FAILED: items.filter((entry) => entry.status === "FAILED").length,
    },
    items,
  };
}

async function readReport(filePath: string): Promise<DurableSymbolicBatchRunReport> {
  return JSON.parse(await readFile(filePath, "utf8")) as DurableSymbolicBatchRunReport;
}

describe("durable symbolic recreation batch reports", () => {
  it("atomically retains timestamped outcomes, exact failures, and the final summary", async () => {
    const root = await fixtureRoot();
    const arguments_ = parseSymbolicRecreationBatchArguments(["--all"]);
    const reporter = createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: arguments_,
      runId: "run-one",
      now: clock(
        "2026-09-08T10:00:00.000Z",
        "2026-09-08T10:00:01.000Z",
        "2026-09-08T10:00:02.000Z",
        "2026-09-08T10:00:03.000Z",
        "2026-09-08T10:00:04.000Z",
        "2026-09-08T10:00:05.000Z",
      ),
    });
    const first = item(VIDEO_ID);
    const exactFailure = `runner line one\n${"x".repeat(2_000)}\u0000runner line two`;
    const second = item(SECOND_VIDEO_ID, {
      status: "FAILED",
      disposition: null,
      destination: null,
      detail: "bounded console reason",
      failureReason: exactFailure,
    });

    reporter.recordProgress({ type: "started", index: 1, total: 2, videoId: VIDEO_ID });
    reporter.recordProgress({ type: "terminal", index: 1, total: 2, item: first });
    reporter.recordProgress({ type: "started", index: 2, total: 2, videoId: SECOND_VIDEO_ID });
    reporter.recordProgress({ type: "terminal", index: 2, total: 2, item: second });
    const reportPath = reporter.complete(summary([first, second]));

    const reportBytes = await readFile(reportPath, "utf8");
    const report = JSON.parse(reportBytes) as DurableSymbolicBatchRunReport;
    expect(report).toMatchObject({
      status: "COMPLETED",
      startedAt: "2026-09-08T10:00:00.000Z",
      finishedAt: "2026-09-08T10:00:05.000Z",
      summary: {
        selected: 2,
        processed: 2,
        pending: 0,
        interrupted: false,
        counts: { HYBRID: 1, SMALL_FALLBACK: 0, FAILED: 1 },
      },
    });
    expect(report.outcomes[0]).toMatchObject({
      videoId: VIDEO_ID,
      startedAt: "2026-09-08T10:00:01.000Z",
      finishedAt: "2026-09-08T10:00:02.000Z",
    });
    expect(report.outcomes[1]?.failureReason).toBe(exactFailure);
    expect(report.inFlight).toEqual([]);

    const eventNames = await readdir(path.join(reporter.runDirectory, "events"));
    expect(eventNames).toEqual([
      `000001-started-${VIDEO_ID}.json`,
      `000002-terminal-${VIDEO_ID}.json`,
      `000003-started-${SECOND_VIDEO_ID}.json`,
      `000004-terminal-${SECOND_VIDEO_ID}.json`,
    ]);
    const terminalEvent = JSON.parse(await readFile(
      path.join(reporter.runDirectory, "events", eventNames[3]!),
      "utf8",
    )) as { outcome: SymbolicRecreationBatchItem; summaryAfter: { processed: number } };
    expect(terminalEvent.outcome.failureReason).toBe(exactFailure);
    expect(terminalEvent.summaryAfter.processed).toBe(2);

    await expect(async () => reporter.complete(summary([first, second])))
      .rejects.toThrow("already final");
    expect(await readFile(reportPath, "utf8")).toBe(reportBytes);
  });

  it("keeps prior retry reports immutable and records an interrupted retry independently", async () => {
    const root = await fixtureRoot();
    const arguments_ = parseSymbolicRecreationBatchArguments(["--all"]);
    const firstReporter = createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: arguments_,
      runId: "original-run",
      now: clock(
        "2026-09-08T11:00:00.000Z",
        "2026-09-08T11:00:01.000Z",
        "2026-09-08T11:00:02.000Z",
        "2026-09-08T11:00:03.000Z",
      ),
    });
    const failure = item(VIDEO_ID, {
      status: "FAILED",
      disposition: null,
      destination: null,
      detail: "failed",
      failureReason: "first attempt failed exactly",
    });
    firstReporter.recordProgress({ type: "started", index: 1, total: 2, videoId: VIDEO_ID });
    firstReporter.recordProgress({ type: "terminal", index: 1, total: 2, item: failure });
    const firstPath = firstReporter.complete(summary([failure], true));
    const firstBytes = await readFile(firstPath, "utf8");

    const retryReporter = createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: arguments_,
      runId: "retry-run",
      now: clock(
        "2026-09-08T12:00:00.000Z",
        "2026-09-08T12:00:01.000Z",
        "2026-09-08T12:00:02.000Z",
        "2026-09-08T12:00:03.000Z",
      ),
    });
    const resumed = item(VIDEO_ID, { disposition: "resumed" });
    retryReporter.recordProgress({ type: "started", index: 1, total: 2, videoId: VIDEO_ID });
    retryReporter.recordProgress({ type: "terminal", index: 1, total: 2, item: resumed });
    const retryPath = retryReporter.complete(summary([resumed], true));

    expect(retryPath).not.toBe(firstPath);
    expect(await readFile(firstPath, "utf8")).toBe(firstBytes);
    expect((await readReport(firstPath)).outcomes[0]?.failureReason)
      .toBe("first attempt failed exactly");
    expect(await readReport(retryPath)).toMatchObject({
      status: "INTERRUPTED",
      summary: { processed: 1, pending: 1, interrupted: true },
      outcomes: [{ videoId: VIDEO_ID, disposition: "resumed" }],
    });
  });

  it("records fatal interruption state without losing the in-flight start", async () => {
    const root = await fixtureRoot();
    const reporter = createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: parseSymbolicRecreationBatchArguments(["--all"]),
      runId: "fatal-run",
      now: clock(
        "2026-09-08T13:00:00.000Z",
        "2026-09-08T13:00:01.000Z",
        "2026-09-08T13:00:02.000Z",
      ),
    });
    reporter.recordProgress({ type: "started", index: 1, total: 2, videoId: VIDEO_ID });
    reporter.fail(new Error("fatal\nreason\u0000exact"));

    expect(await readReport(reporter.reportPath)).toMatchObject({
      status: "FAILED",
      fatalFailureReason: "fatal\nreason\u0000exact",
      summary: { selected: 2, processed: 0, pending: 2 },
      inFlight: [{
        videoId: VIDEO_ID,
        startedAt: "2026-09-08T13:00:01.000Z",
      }],
    });
  });

  it("rejects traversal, absolute paths, unsafe run IDs, and linked report roots", async () => {
    const root = await fixtureRoot();
    const baseArguments = parseSymbolicRecreationBatchArguments(["--all"]);

    expect(() => createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: { ...baseArguments, reportRoot: "var/../outside" },
    })).toThrow("safe path below project-local var");
    expect(() => createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: { ...baseArguments, reportRoot: "C:/outside" },
    })).toThrow("safe path below project-local var");
    expect(() => createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: baseArguments,
      runId: "../outside",
    })).toThrow("not path-safe");

    const external = await fixtureRoot();
    await mkdir(path.join(root, "var"));
    await symlink(
      external,
      path.join(root, "var", "private-library"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(() => createSymbolicBatchRunReporter({
      projectRoot: root,
      arguments: baseArguments,
      runId: "linked-run",
    })).toThrow("cannot contain links");
  });
});
