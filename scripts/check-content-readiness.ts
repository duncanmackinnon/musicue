import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  formatContentReadiness,
  inspectContentReadiness,
} from "../src/lib/server/content-readiness";

export async function checkContentReadinessFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const knownArguments = new Set(["--help", "-h", "--json"]);
  const unknown = argumentsList.find((argument) => !knownArguments.has(argument));
  if (unknown) throw new Error(`Unknown content readiness option: ${unknown}`);
  if (argumentsList.includes("--help") || argumentsList.includes("-h")) {
    process.stdout.write(`Usage: pnpm content:check [--json]\n\nRuns an offline, read-only audit of the bulk-v2 inventory, YouTube and original-\nrelease evidence, reviews, separation checkpoints, and seeded SQLite rows. It fully\nverifies source and WAV hashes. PARTIAL means a playable subset exists but inventory\nentries remain unresolved, and exits non-zero. The command never calls external\nservices, downloads recordings or models, changes the database, or rewrites legacy\nfixed-five files.\n`);
    return;
  }
  const report = await inspectContentReadiness();
  process.stdout.write(
    argumentsList.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatContentReadiness(report),
  );
  if (report.overall !== "READY") process.exitCode = 1;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  checkContentReadinessFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Content readiness check failed"}\n`);
    process.exitCode = 1;
  });
}
