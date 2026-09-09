import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  boundedSymbolicBatchError,
  parseSymbolicRecreationBatchArguments,
  runSymbolicRecreationBatch,
  type SymbolicRecreationBatchProgress,
  type SymbolicRecreationBatchSummary,
} from "../src/lib/catalog/private-library-symbolic-batch";
import { createSymbolicBatchRunReporter } from "../src/lib/catalog/private-library-symbolic-batch-report";

const HELP = `Usage: pnpm library:recreate:all [options]
       pnpm library:recreate:batch -- --video-id <YouTube ID> [options]

Sequentially recreates the strict local inventory with the hybrid symbolic
profile. Exactly one GPU job runs at a time. Each song is independently atomic,
so rerunning verifies completed songs and retries incomplete songs. Results stay
isolated for review; this command never changes game audio or the database.

Selection (choose exactly one; library:recreate:all supplies --all):
  --all                    Process the complete inventory
  --video-id <id>          Process one exact ID (repeatable)
  --limit <count>          Process at most this many selected IDs
  --report-root <path>     Private project-local run ledgers
                           (default var/private-library/recreation-runs)

Recreation options:
  --inventory <path>       Inventory JSON
  --checkpoint-root <path> Existing separation checkpoints
  --media-root <path>      Media root containing private/ (default var/media)
  --output-root <path>     Isolated output (default var/private-library/recreations)
  --device <device>        auto, cpu, cuda, or cuda:<index> (default cuda)
  --beam-size <1-8>        Set both deterministic beam widths (default 4)
  --small-beam-size <1-8>  Small beam width override
  --medium-beam-size <1-8> Medium beam width override
  --small-dtype <type>     Small dtype (default float32)
  --medium-dtype <type>    Medium dtype (default float16)
  --cfg-coef <0.1-4>       Classifier-free guidance coefficient (default 1)
  --hybrid-runner-command  Test/development hybrid runner override
  --percussion-rescue-python <path>
                           Opt in to the pinned CPU-only Omnizart drum rescue
  --vocal-rescue-python <path>
                           Opt in to the pinned CPU-only Basic Pitch vocal rescue
  --small-runner-command   Test/development Small runner override
  --renderer-command <p>   Test/development renderer override
  --help                   Show this help
`;

function progressLine(progress: SymbolicRecreationBatchProgress): string {
  const position = `[${String(progress.index).padStart(3, "0")}/${String(
    progress.total,
  ).padStart(3, "0")}]`;
  if (progress.type === "started") return `${position} ${progress.videoId}: running\n`;
  const disposition = progress.item.disposition
    ? ` (${progress.item.disposition})`
    : "";
  const detail = progress.item.detail ? ` — ${progress.item.detail}` : "";
  return `${position} ${progress.item.videoId}: ${progress.item.status}${disposition}${detail}\n`;
}

function summaryLine(summary: SymbolicRecreationBatchSummary): string {
  const suffix = summary.interrupted
    ? `; interrupted safely with ${summary.pending} pending`
    : "";
  return `Recreation summary: ${summary.counts.HYBRID} HYBRID, ${summary.counts.SMALL_FALLBACK} SMALL_FALLBACK, ${summary.counts.FAILED} FAILED; ${summary.processed}/${summary.selected} processed${suffix}.\n`;
}

export async function recreatePrivateLibraryBatchFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<SymbolicRecreationBatchSummary | null> {
  const arguments_ = parseSymbolicRecreationBatchArguments(argumentsList);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return null;
  }

  const controller = new AbortController();
  const reporter = createSymbolicBatchRunReporter({
    projectRoot: process.cwd(),
    arguments: arguments_,
  });
  let signalCount = 0;
  const requestStop = () => {
    signalCount += 1;
    if (signalCount === 1) {
      controller.abort();
      process.stderr.write(
        "Interruption requested; finishing the current atomic song before stopping.\n",
      );
      return;
    }
    process.exitCode = 130;
  };
  process.once("SIGINT", requestStop);
  process.once("SIGTERM", requestStop);
  try {
    let summary: SymbolicRecreationBatchSummary;
    let reportPath: string;
    try {
      summary = await runSymbolicRecreationBatch(arguments_, {
        signal: controller.signal,
        onProgress: (progress) => {
          reporter.recordProgress(progress);
          const line = progressLine(progress);
          if (progress.type === "terminal" && progress.item.status === "FAILED") {
            process.stderr.write(line);
          } else process.stdout.write(line);
        },
      });
      reportPath = reporter.complete(summary);
    } catch (error) {
      try {
        reporter.fail(error);
      } catch (reportError) {
        throw new AggregateError(
          [error, reportError],
          "The recreation batch and its durable run report both failed.",
        );
      }
      throw error;
    }
    process.stdout.write(summaryLine(summary));
    process.stdout.write(`Private run report: ${reportPath}\n`);
    process.stdout.write(
      "All artifacts remain review-only; game audio and database records were not changed.\n",
    );
    return summary;
  } finally {
    process.removeListener("SIGINT", requestStop);
    process.removeListener("SIGTERM", requestStop);
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  recreatePrivateLibraryBatchFromCli().then((summary) => {
    if (summary?.interrupted) process.exitCode = 130;
    else if (summary && summary.counts.FAILED > 0) process.exitCode = 1;
  }).catch((error: unknown) => {
    process.stderr.write(`${boundedSymbolicBatchError(error)}\n`);
    process.exitCode = 1;
  });
}
