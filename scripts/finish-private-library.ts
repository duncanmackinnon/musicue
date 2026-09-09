import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parseApprovedAuditionArguments,
  prepareApprovedSymbolicAuditions,
  type ApprovedAuditionBatchResult,
} from "../src/lib/catalog/private-library-approved-audition";
import {
  parsePendingReviewArguments,
  preparePendingReviewReport,
} from "../src/lib/catalog/private-library-pending-review";
import type { SymbolicRecreationBatchSummary } from "../src/lib/catalog/private-library-symbolic-batch";
import { disconnectDatabaseForTests } from "../src/lib/server/db-core";
import { approveExactPrivateLibraryFromCli } from "./approve-exact-private-library";
import { hydratePrivateLibraryMusicBrainzFromCli } from "./hydrate-private-library-musicbrainz";
import { hydratePrivateLibraryYouTubeFromCli } from "./hydrate-private-library-youtube";
import { privateLibraryStatus } from "./private-library-status";
import { recreatePrivateLibraryBatchFromCli } from "./recreate-private-library-batch";
import { suggestPrivateLibraryIdentitiesFromCli } from "./suggest-private-library-identities";

const HELP = `Usage: pnpm library:finish [options]

Finishes every automatic, local preparation step for the private song corpus.
The command is resumable: completed recreations are hash-verified and skipped,
while incomplete songs are retried one at a time. It installs the pinned local
renderer and role-specific rescue tools when they are missing, refreshes cached
catalogue evidence, creates progressive listening pages, and writes review
queues for the few decisions that genuinely require a person.

Options:
  --skip-metadata       Keep the current catalogue evidence unchanged
  --skip-tool-setup     Do not install missing renderer/rescue tools
  --repair-tools        Re-run every pinned tool setup even when files exist
  --skip-auditions      Do not create the progressive listening queue
  --limit <count>       Process only the first count inventory entries
  --device <device>     auto, cpu, cuda, or cuda:<index> (default cuda)
  --beam-size <1-8>     Set both deterministic MuScriptor beam widths
  --small-beam-size N   Override the Small beam width
  --medium-beam-size N  Override the Medium beam width
  --small-dtype <type>  Small dtype (default float32)
  --medium-dtype <type> Medium dtype (default float16)
  --cfg-coef <number>   Classifier-free guidance coefficient
  --help                Show this help

This command never approves ambiguous metadata, guesses an ambiguous MIDI role,
records a listening decision, uploads media, changes a remote database, or
publishes a song. Those remaining human decisions are collected into two local
pages at the end.
`;

const FORWARDED_VALUE_OPTIONS = new Set([
  "--limit",
  "--device",
  "--beam-size",
  "--small-beam-size",
  "--medium-beam-size",
  "--small-dtype",
  "--medium-dtype",
  "--cfg-coef",
]);

const CLASSIFICATION_REVIEW_MARKER = /MIDI role classification (?:still )?needs review/iu;

export type FinishPrivateLibraryArguments = {
  help: boolean;
  refreshMetadata: boolean;
  setupTools: boolean;
  repairTools: boolean;
  prepareAuditions: boolean;
  batchArguments: string[];
};

export type FinishPrivateLibraryFailure = {
  stage: "METADATA" | "TOOL_SETUP" | "RECREATION" | "AUDITION";
  label: string;
  message: string;
};

export type FinishPrivateLibraryResult = {
  batch: SymbolicRecreationBatchSummary | null;
  classificationReviewVideoIds: string[];
  automaticFailures: FinishPrivateLibraryFailure[];
  pendingCatalogueReviewPath: string | null;
  pendingCatalogueReviewCount: number | null;
  audition: ApprovedAuditionBatchResult | null;
  interrupted: boolean;
};

type PinnedTool = {
  label: string;
  setupScript: string;
  readinessFiles: string[];
};

export type FinishPrivateLibraryDependencies = {
  fileIsReady: (filePath: string) => Promise<boolean>;
  runPowerShellSetup: (scriptPath: string) => Promise<void>;
  status: typeof privateLibraryStatus;
  hydrateYouTube: typeof hydratePrivateLibraryYouTubeFromCli;
  suggestIdentities: typeof suggestPrivateLibraryIdentitiesFromCli;
  hydrateReleaseEvidence: typeof hydratePrivateLibraryMusicBrainzFromCli;
  approveExact: typeof approveExactPrivateLibraryFromCli;
  recreateBatch: typeof recreatePrivateLibraryBatchFromCli;
  preparePendingReview: typeof preparePendingReviewReport;
  prepareApprovedAuditions: typeof prepareApprovedSymbolicAuditions;
};

function requiredValue(values: readonly string[], index: number): string {
  const value = values[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${values[index]} requires a value.`);
  }
  return value;
}

export function parseFinishPrivateLibraryArguments(
  values: readonly string[],
): FinishPrivateLibraryArguments {
  const result: FinishPrivateLibraryArguments = {
    help: false,
    refreshMetadata: true,
    setupTools: true,
    repairTools: false,
    prepareAuditions: true,
    batchArguments: ["--all"],
  };
  const seen = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      result.help = true;
      continue;
    }
    if (argument === "--skip-metadata") {
      result.refreshMetadata = false;
      continue;
    }
    if (argument === "--skip-tool-setup") {
      result.setupTools = false;
      continue;
    }
    if (argument === "--repair-tools") {
      result.repairTools = true;
      continue;
    }
    if (argument === "--skip-auditions") {
      result.prepareAuditions = false;
      continue;
    }
    if (!argument || !FORWARDED_VALUE_OPTIONS.has(argument)) {
      throw new Error(`Unknown library-finisher option: ${argument}`);
    }
    if (seen.has(argument)) throw new Error(`Pass ${argument} at most once.`);
    result.batchArguments.push(argument, requiredValue(values, index));
    seen.add(argument);
    index += 1;
  }
  if (result.repairTools && !result.setupTools) {
    throw new Error("--repair-tools cannot be combined with --skip-tool-setup.");
  }
  return result;
}

function boundedMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const normalized = raw
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim() || "Unknown failure.";
  return normalized.length <= 600 ? normalized : `${normalized.slice(0, 599)}…`;
}

export function partitionRecreationFailures(
  batch: SymbolicRecreationBatchSummary,
): {
  classificationReviewVideoIds: string[];
  automaticFailures: FinishPrivateLibraryFailure[];
} {
  const classificationReviewVideoIds: string[] = [];
  const automaticFailures: FinishPrivateLibraryFailure[] = [];
  for (const item of batch.items) {
    if (item.status !== "FAILED") continue;
    const reason = item.failureReason ?? item.detail ?? "Unknown recreation failure.";
    if (CLASSIFICATION_REVIEW_MARKER.test(reason)) {
      classificationReviewVideoIds.push(item.videoId);
    } else {
      automaticFailures.push({
        stage: "RECREATION",
        label: item.videoId,
        message: boundedMessage(reason),
      });
    }
  }
  return { classificationReviewVideoIds, automaticFailures };
}

async function fileIsReady(filePath: string): Promise<boolean> {
  try {
    const facts = await lstat(filePath);
    if (facts.isSymbolicLink()) {
      throw new Error(`Pinned tool readiness path may not be a symbolic link: ${filePath}`);
    }
    return facts.isFile() && facts.size > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function runPowerShellSetup(scriptPath: string): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error(
      "Automatic pinned renderer/rescue setup currently requires Windows PowerShell. "
      + "Install the tools separately and rerun with --skip-tool-setup.",
    );
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "pwsh.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { cwd: process.cwd(), stdio: "inherit", windowsHide: true },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(
        signal
          ? `Tool setup was interrupted by ${signal}.`
          : `Tool setup exited with code ${code ?? "unknown"}.`,
      ));
    });
  });
}

function pinnedTools(projectRoot: string): PinnedTool[] {
  const toolRoot = path.join(projectRoot, "tools", "symbolic-recreation");
  return [
    {
      label: "PCM renderer",
      setupScript: path.join(toolRoot, "setup-renderer.ps1"),
      readinessFiles: [
        path.join(toolRoot, "vendor", "renderer-install-receipt.json"),
        path.join(toolRoot, "vendor", "fluidsynth-2.6.0", "bin", "fluidsynth.exe"),
        path.join(toolRoot, "vendor", "soundfonts", "MuseScore_General.sf2"),
      ],
    },
    {
      label: "Omnizart drum rescue",
      setupScript: path.join(toolRoot, "setup-omnizart-rescue.ps1"),
      readinessFiles: [
        path.join(toolRoot, ".venv-omnizart", "Scripts", "python.exe"),
        path.join(
          toolRoot,
          ".venv-omnizart",
          "Lib",
          "site-packages",
          "omnizart-0.6.3.dist-info",
          "direct_url.json",
        ),
        path.join(
          toolRoot,
          ".venv-omnizart",
          "Lib",
          "site-packages",
          "omnizart-0.6.3.dist-info",
          "musicue_runtime.json",
        ),
        path.join(
          toolRoot,
          ".venv-omnizart",
          "Lib",
          "site-packages",
          "omnizart",
          "checkpoints",
          "drum",
          "drum_keras",
          "variables",
          "variables.data-00000-of-00001",
        ),
      ],
    },
    {
      label: "Spotify Basic Pitch vocal rescue",
      setupScript: path.join(toolRoot, "setup-basic-pitch-vocal-rescue.ps1"),
      readinessFiles: [
        path.join(toolRoot, ".venv-basic-pitch", "Scripts", "python.exe"),
        path.join(
          toolRoot,
          ".venv-basic-pitch",
          "Lib",
          "site-packages",
          "basic_pitch-0.4.0.dist-info",
          "METADATA",
        ),
        path.join(
          toolRoot,
          ".venv-basic-pitch",
          "Lib",
          "site-packages",
          "basic_pitch",
          "saved_models",
          "icassp_2022",
          "nmp.onnx",
        ),
      ],
    },
  ];
}

async function ensurePinnedTool(
  tool: PinnedTool,
  input: {
    repair: boolean;
    dependencies: Pick<FinishPrivateLibraryDependencies, "fileIsReady" | "runPowerShellSetup">;
  },
): Promise<boolean> {
  const ready = (await Promise.all(
    tool.readinessFiles.map(input.dependencies.fileIsReady),
  )).every(Boolean);
  if (ready && !input.repair) {
    process.stdout.write(`Ready: ${tool.label}\n`);
    return true;
  }
  let lastFailure: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    process.stdout.write(
      `${ready ? "Verifying/repairing" : "Installing"} ${tool.label} (attempt ${attempt}/3)...\n`,
    );
    try {
      await input.dependencies.runPowerShellSetup(tool.setupScript);
      const verified = (await Promise.all(
        tool.readinessFiles.map(input.dependencies.fileIsReady),
      )).every(Boolean);
      if (!verified) throw new Error("Setup completed without all required local files.");
      return true;
    } catch (error) {
      lastFailure = error;
      if (attempt < 3) {
        process.stderr.write(
          `${tool.label} setup attempt ${attempt} failed; retrying safely. ${boundedMessage(error)}\n`,
        );
      }
    }
  }
  throw lastFailure;
}

const defaultDependencies: FinishPrivateLibraryDependencies = {
  fileIsReady,
  runPowerShellSetup,
  status: privateLibraryStatus,
  hydrateYouTube: hydratePrivateLibraryYouTubeFromCli,
  suggestIdentities: suggestPrivateLibraryIdentitiesFromCli,
  hydrateReleaseEvidence: hydratePrivateLibraryMusicBrainzFromCli,
  approveExact: approveExactPrivateLibraryFromCli,
  recreateBatch: recreatePrivateLibraryBatchFromCli,
  preparePendingReview: preparePendingReviewReport,
  prepareApprovedAuditions: prepareApprovedSymbolicAuditions,
};

export async function finishPrivateLibraryFromCli(
  values: readonly string[] = process.argv.slice(2),
  dependencies: FinishPrivateLibraryDependencies = defaultDependencies,
): Promise<FinishPrivateLibraryResult | null> {
  const arguments_ = parseFinishPrivateLibraryArguments(values);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return null;
  }

  const projectRoot = path.resolve(process.cwd());
  const failures: FinishPrivateLibraryFailure[] = [];
  let pendingCatalogueReviewPath: string | null = null;
  let pendingCatalogueReviewCount: number | null = null;

  process.stdout.write("\nMusiCue private-library finisher\n");
  process.stdout.write("Completed work will be verified and reused. No content will be published.\n\n");

  if (arguments_.refreshMetadata) {
    process.stdout.write("[1/4] Resuming catalogue evidence\n");
    try {
      const initialStatus = await dependencies.status();
      if (
        !initialStatus.youtubeEvidence.boundToInventory
        || initialStatus.youtubeEvidence.available !== initialStatus.inventory.files
      ) {
        await dependencies.hydrateYouTube([]);
      } else {
        process.stdout.write("Ready: current YouTube evidence covers the inventory.\n");
      }
      await dependencies.suggestIdentities([]);
      await dependencies.hydrateReleaseEvidence([]);
      await dependencies.approveExact([]);
      const pending = await dependencies.preparePendingReview(
        parsePendingReviewArguments(["report"]),
      );
      pendingCatalogueReviewPath = path.resolve(pending.pagePath);
      pendingCatalogueReviewCount = pending.model.items.length;
      process.stdout.write(
        `Catalogue review queue: ${pending.model.items.length} item(s) at ${pendingCatalogueReviewPath}\n`,
      );
    } catch (error) {
      failures.push({ stage: "METADATA", label: "catalogue evidence", message: boundedMessage(error) });
      process.stderr.write(`Catalogue evidence did not finish: ${boundedMessage(error)}\n`);
    }
  } else {
    process.stdout.write("[1/4] Catalogue evidence skipped by request\n");
  }

  process.stdout.write("\n[2/4] Checking pinned local audio tools\n");
  const readyTools = new Map<string, boolean>();
  for (const tool of pinnedTools(projectRoot)) {
    if (!arguments_.setupTools) {
      const ready = (await Promise.all(tool.readinessFiles.map(dependencies.fileIsReady)))
        .every(Boolean);
      readyTools.set(tool.label, ready);
      if (!ready) {
        failures.push({
          stage: "TOOL_SETUP",
          label: tool.label,
          message: "Required local files are missing and --skip-tool-setup was supplied.",
        });
      }
      continue;
    }
    try {
      readyTools.set(tool.label, await ensurePinnedTool(tool, {
        repair: arguments_.repairTools,
        dependencies,
      }));
    } catch (error) {
      readyTools.set(tool.label, false);
      failures.push({ stage: "TOOL_SETUP", label: tool.label, message: boundedMessage(error) });
      process.stderr.write(`${tool.label} is unavailable: ${boundedMessage(error)}\n`);
    }
  }

  const toolRoot = path.join("tools", "symbolic-recreation");
  const batchArguments = [...arguments_.batchArguments];
  if (readyTools.get("Omnizart drum rescue")) {
    batchArguments.push(
      "--percussion-rescue-python",
      path.join(toolRoot, ".venv-omnizart", "Scripts", "python.exe"),
    );
  }
  if (readyTools.get("Spotify Basic Pitch vocal rescue")) {
    batchArguments.push(
      "--vocal-rescue-python",
      path.join(toolRoot, ".venv-basic-pitch", "Scripts", "python.exe"),
    );
  }

  process.stdout.write("\n[3/4] Resuming symbolic recreations (one GPU job at a time)\n");
  let batch: SymbolicRecreationBatchSummary | null = null;
  try {
    batch = await dependencies.recreateBatch(batchArguments);
  } catch (error) {
    failures.push({ stage: "RECREATION", label: "batch", message: boundedMessage(error) });
    process.stderr.write(`The recreation batch stopped: ${boundedMessage(error)}\n`);
  }

  const partitioned = batch
    ? partitionRecreationFailures(batch)
    : { classificationReviewVideoIds: [], automaticFailures: [] };
  failures.push(...partitioned.automaticFailures);
  const interrupted = batch?.interrupted === true;

  let audition: ApprovedAuditionBatchResult | null = null;
  if (arguments_.prepareAuditions && !interrupted) {
    process.stdout.write("\n[4/4] Building the progressive listening queue\n");
    try {
      audition = await dependencies.prepareApprovedAuditions(
        parseApprovedAuditionArguments([]),
      );
      process.stdout.write(
        `Listening queue: ${audition.entries.length}/${audition.approvedCount} ready, `
          + `${audition.skipped.length} awaiting recreation, ${audition.failures.length} invalid.\n`,
      );
      process.stdout.write(`Review index: ${path.resolve(audition.indexPath)}\n`);
      failures.push(...audition.failures.map((failure) => ({
        stage: "AUDITION" as const,
        label: failure.videoId,
        message: failure.message,
      })));
    } catch (error) {
      failures.push({ stage: "AUDITION", label: "listening queue", message: boundedMessage(error) });
      process.stderr.write(`The listening queue did not finish: ${boundedMessage(error)}\n`);
    }
  } else {
    process.stdout.write(
      interrupted
        ? "\n[4/4] Listening queue deferred because the batch was interrupted\n"
        : "\n[4/4] Listening queue skipped by request\n",
    );
  }

  process.stdout.write("\nAutomatic pass summary\n");
  if (batch) {
    process.stdout.write(
      `  Recreations: ${batch.counts.HYBRID} hybrid, ${batch.counts.SMALL_FALLBACK} small fallback, `
        + `${batch.counts.FAILED} unfinished.\n`,
    );
  }
  if (partitioned.classificationReviewVideoIds.length > 0) {
    process.stdout.write(
      `  MIDI role decisions needed: ${partitioned.classificationReviewVideoIds.join(", ")}\n`,
    );
    process.stdout.write(
      "  Inspect them together with: pnpm library:classification -- list\n",
    );
  }
  if (pendingCatalogueReviewCount !== null) {
    process.stdout.write(`  Catalogue decisions needed: ${pendingCatalogueReviewCount}.\n`);
  }
  if (failures.length > 0) {
    process.stderr.write(`  Automatic failures: ${failures.length}. Re-run this same command after correcting them.\n`);
    for (const failure of failures) {
      process.stderr.write(`  - ${failure.stage} ${failure.label}: ${failure.message}\n`);
    }
  } else {
    process.stdout.write("  Automatic work completed successfully.\n");
  }
  process.stdout.write(
    "No listening approval, ambiguous identity/role decision, upload, database import, schedule, or publication was performed.\n",
  );

  return {
    batch,
    classificationReviewVideoIds: partitioned.classificationReviewVideoIds,
    automaticFailures: failures,
    pendingCatalogueReviewPath,
    pendingCatalogueReviewCount,
    audition,
    interrupted,
  };
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  finishPrivateLibraryFromCli()
    .then((result) => {
      if (result?.interrupted) process.exitCode = 130;
      else if (result && result.automaticFailures.length > 0) process.exitCode = 1;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${boundedMessage(error)}\n`);
      process.exitCode = 1;
    })
    .finally(async () => disconnectDatabaseForTests());
}
