import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type {
  SymbolicRecreationBatchArguments,
  SymbolicRecreationBatchItem,
  SymbolicRecreationBatchProgress,
  SymbolicRecreationBatchSummary,
  SymbolicRecreationBatchTerminalStatus,
} from "./private-library-symbolic-batch";

export const SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION = 1;

type BatchCounts = Record<SymbolicRecreationBatchTerminalStatus, number>;

export type DurableSymbolicBatchSummary = {
  selected: number | null;
  processed: number;
  pending: number | null;
  interrupted: boolean;
  counts: BatchCounts;
};

export type DurableSymbolicBatchOutcome = SymbolicRecreationBatchItem & {
  index: number;
  total: number;
  startedAt: string;
  finishedAt: string;
};

export type DurableSymbolicBatchRunReport = {
  schemaVersion: typeof SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION;
  kind: "MUSICUE_PRIVATE_SYMBOLIC_BATCH_RUN_REPORT";
  privacy: "PRIVATE_LOCAL_ONLY";
  runId: string;
  status: "COMPLETED" | "INTERRUPTED" | "FAILED";
  startedAt: string;
  finishedAt: string;
  selection: {
    mode: "ALL" | "VIDEO_IDS";
    requestedVideoIds: string[];
    limit: number | null;
  };
  summary: DurableSymbolicBatchSummary;
  outcomes: DurableSymbolicBatchOutcome[];
  inFlight: Array<{
    index: number;
    total: number;
    videoId: string;
    startedAt: string;
  }>;
  fatalFailureReason: string | null;
};

type ReporterClock = () => Date;

export type CreateSymbolicBatchRunReporterOptions = {
  projectRoot: string;
  arguments: SymbolicRecreationBatchArguments;
  now?: ReporterClock;
  /** Test-only deterministic override; production callers should leave this unset. */
  runId?: string;
};

type StartedItem = {
  index: number;
  total: number;
  videoId: string;
  startedAt: string;
};

const EMPTY_COUNTS: BatchCounts = {
  HYBRID: 0,
  SMALL_FALLBACK: 0,
  FAILED: 0,
};

function isContainedBy(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function reportRootSegments(reportRoot: string): string[] {
  const segments = reportRoot.split("/");
  if (
    path.posix.isAbsolute(reportRoot)
    || path.win32.isAbsolute(reportRoot)
    || segments.length < 2
    || segments[0] !== "var"
    || segments.some((segment) => (
      segment.length === 0
      || segment === "."
      || segment === ".."
      || !/^[A-Za-z0-9._-]+$/u.test(segment)
    ))
  ) {
    throw new Error("The symbolic batch report root must be a safe path below project-local var/.");
  }
  return segments;
}

function ensurePrivateDirectory(projectRoot: string, reportRoot: string): string {
  const canonicalProjectRoot = realpathSync(projectRoot);
  if (!lstatSync(canonicalProjectRoot).isDirectory()) {
    throw new Error("The symbolic batch report project root must be a directory.");
  }

  let current = canonicalProjectRoot;
  for (const segment of reportRootSegments(reportRoot)) {
    current = path.join(current, segment);
    try {
      mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const metadata = lstatSync(current);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error("The symbolic batch report path cannot contain links or non-directories.");
    }
  }

  const canonicalReportRoot = realpathSync(current);
  if (!isContainedBy(canonicalProjectRoot, canonicalReportRoot)) {
    throw new Error("The symbolic batch report root escapes the project.");
  }
  return canonicalReportRoot;
}

function validateRunId(runId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(runId)) {
    throw new Error("The symbolic batch run ID is not path-safe.");
  }
  return runId;
}

function generatedRunId(startedAt: Date): string {
  const timestamp = startedAt.toISOString().replace(/[-:.]/gu, "");
  return `${timestamp}-${randomUUID()}`;
}

/**
 * Publishes a create-only JSON file. The complete, fsynced temporary inode is
 * hard-linked into place, so a prior run record can never be replaced.
 */
function writeImmutableJson(filePath: string, value: unknown): void {
  const parent = path.dirname(filePath);
  const temporary = path.join(parent, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;
  let published = false;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    linkSync(temporary, filePath);
    published = true;
  } finally {
    if (descriptor !== null) closeSync(descriptor);
    if (existsSync(temporary)) {
      try {
        unlinkSync(temporary);
      } catch (error) {
        // Once the hard link is visible, cleanup cannot invalidate the record.
        // Before publication, preserve the original filesystem failure.
        if (!published) throw error;
      }
    }
  }
}

function countsFor(outcomes: readonly DurableSymbolicBatchOutcome[]): BatchCounts {
  return outcomes.reduce<BatchCounts>(
    (counts, outcome) => ({
      ...counts,
      [outcome.status]: counts[outcome.status] + 1,
    }),
    { ...EMPTY_COUNTS },
  );
}

function summariesMatch(
  expected: DurableSymbolicBatchSummary,
  actual: SymbolicRecreationBatchSummary,
): boolean {
  return expected.selected === actual.selected
    && expected.processed === actual.processed
    && expected.pending === actual.pending
    && expected.interrupted === actual.interrupted
    && expected.counts.HYBRID === actual.counts.HYBRID
    && expected.counts.SMALL_FALLBACK === actual.counts.SMALL_FALLBACK
    && expected.counts.FAILED === actual.counts.FAILED;
}

export class SymbolicBatchRunReporter {
  readonly runId: string;
  readonly runDirectory: string;
  readonly reportPath: string;

  private readonly now: ReporterClock;
  private readonly startedAt: string;
  private readonly selection: DurableSymbolicBatchRunReport["selection"];
  private readonly eventDirectory: string;
  private readonly started = new Map<string, StartedItem>();
  private readonly outcomes: DurableSymbolicBatchOutcome[] = [];
  private eventSequence = 0;
  private selectedTotal: number | null = null;
  private finalized = false;

  constructor(options: CreateSymbolicBatchRunReporterOptions) {
    this.now = options.now ?? (() => new Date());
    const started = this.now();
    this.startedAt = started.toISOString();
    this.runId = validateRunId(options.runId ?? generatedRunId(started));
    this.selection = {
      mode: options.arguments.all ? "ALL" : "VIDEO_IDS",
      requestedVideoIds: [...options.arguments.videoIds],
      limit: options.arguments.limit ?? null,
    };

    const root = ensurePrivateDirectory(
      options.projectRoot,
      options.arguments.reportRoot,
    );
    this.runDirectory = path.join(root, this.runId);
    mkdirSync(this.runDirectory, { mode: 0o700 });
    this.eventDirectory = path.join(this.runDirectory, "events");
    mkdirSync(this.eventDirectory, { mode: 0o700 });
    this.reportPath = path.join(this.runDirectory, "report.json");

    writeImmutableJson(path.join(this.runDirectory, "started.json"), {
      schemaVersion: SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION,
      kind: "MUSICUE_PRIVATE_SYMBOLIC_BATCH_RUN_STARTED",
      privacy: "PRIVATE_LOCAL_ONLY",
      runId: this.runId,
      startedAt: this.startedAt,
      selection: this.selection,
    });
  }

  recordProgress(progress: SymbolicRecreationBatchProgress): void {
    if (this.finalized) throw new Error("The symbolic batch run report is already final.");
    if (this.selectedTotal !== null && this.selectedTotal !== progress.total) {
      throw new Error("The symbolic batch run total changed during reporting.");
    }
    this.selectedTotal = progress.total;

    if (progress.type === "started") {
      if (this.started.has(progress.videoId) || this.outcomes.some((item) => item.videoId === progress.videoId)) {
        throw new Error(`Duplicate symbolic batch start for ${progress.videoId}.`);
      }
      const item: StartedItem = {
        index: progress.index,
        total: progress.total,
        videoId: progress.videoId,
        startedAt: this.now().toISOString(),
      };
      this.writeEvent("started", progress.videoId, {
        schemaVersion: SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION,
        kind: "MUSICUE_PRIVATE_SYMBOLIC_BATCH_ITEM_STARTED",
        privacy: "PRIVATE_LOCAL_ONLY",
        runId: this.runId,
        ...item,
      });
      this.started.set(progress.videoId, item);
      return;
    }

    const pending = this.started.get(progress.item.videoId);
    if (
      !pending
      || pending.index !== progress.index
      || pending.total !== progress.total
    ) {
      throw new Error(`Missing or mismatched symbolic batch start for ${progress.item.videoId}.`);
    }
    if (
      (progress.item.status === "FAILED" && progress.item.failureReason === null)
      || (progress.item.status !== "FAILED" && progress.item.failureReason !== null)
    ) {
      throw new Error(`Invalid failure reason state for ${progress.item.videoId}.`);
    }

    const outcome: DurableSymbolicBatchOutcome = {
      ...progress.item,
      index: progress.index,
      total: progress.total,
      startedAt: pending.startedAt,
      finishedAt: this.now().toISOString(),
    };
    const nextOutcomes = [...this.outcomes, outcome];
    const summaryAfter: DurableSymbolicBatchSummary = {
      selected: progress.total,
      processed: nextOutcomes.length,
      pending: progress.total - nextOutcomes.length,
      interrupted: false,
      counts: countsFor(nextOutcomes),
    };
    this.writeEvent("terminal", progress.item.videoId, {
      schemaVersion: SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION,
      kind: "MUSICUE_PRIVATE_SYMBOLIC_BATCH_ITEM_TERMINAL",
      privacy: "PRIVATE_LOCAL_ONLY",
      runId: this.runId,
      outcome,
      summaryAfter,
    });
    this.started.delete(progress.item.videoId);
    this.outcomes.push(outcome);
  }

  complete(summary: SymbolicRecreationBatchSummary): string {
    const derived: DurableSymbolicBatchSummary = {
      selected: this.selectedTotal ?? summary.selected,
      processed: this.outcomes.length,
      pending: (this.selectedTotal ?? summary.selected) - this.outcomes.length,
      interrupted: summary.interrupted,
      counts: countsFor(this.outcomes),
    };
    if (!summariesMatch(derived, summary) || this.started.size > 0) {
      throw new Error("The durable symbolic batch report does not match the batch summary.");
    }
    return this.finalize(summary.interrupted ? "INTERRUPTED" : "COMPLETED", derived, null);
  }

  fail(error: unknown): string {
    const selected = this.selectedTotal;
    return this.finalize("FAILED", {
      selected,
      processed: this.outcomes.length,
      pending: selected === null ? null : selected - this.outcomes.length,
      interrupted: false,
      counts: countsFor(this.outcomes),
    }, error instanceof Error ? error.message : String(error));
  }

  private writeEvent(kind: "started" | "terminal", videoId: string, value: unknown): void {
    const nextSequence = this.eventSequence + 1;
    const fileName = `${String(nextSequence).padStart(6, "0")}-${kind}-${videoId}.json`;
    writeImmutableJson(path.join(this.eventDirectory, fileName), value);
    this.eventSequence = nextSequence;
  }

  private finalize(
    status: DurableSymbolicBatchRunReport["status"],
    summary: DurableSymbolicBatchSummary,
    fatalFailureReason: string | null,
  ): string {
    if (this.finalized) throw new Error("The symbolic batch run report is already final.");
    const report: DurableSymbolicBatchRunReport = {
      schemaVersion: SYMBOLIC_BATCH_RUN_REPORT_SCHEMA_VERSION,
      kind: "MUSICUE_PRIVATE_SYMBOLIC_BATCH_RUN_REPORT",
      privacy: "PRIVATE_LOCAL_ONLY",
      runId: this.runId,
      status,
      startedAt: this.startedAt,
      finishedAt: this.now().toISOString(),
      selection: this.selection,
      summary,
      outcomes: [...this.outcomes],
      inFlight: [...this.started.values()].sort((left, right) => left.index - right.index),
      fatalFailureReason,
    };
    writeImmutableJson(this.reportPath, report);
    this.finalized = true;
    return this.reportPath;
  }
}

export function createSymbolicBatchRunReporter(
  options: CreateSymbolicBatchRunReporterOptions,
): SymbolicBatchRunReporter {
  return new SymbolicBatchRunReporter(options);
}
