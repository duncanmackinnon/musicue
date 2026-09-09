import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

import {
  importProductionDraftBundle,
  type ProductionDraftImportResult,
} from "../src/lib/catalog/private-library-production-import";

export type ProductionDraftImportArguments = {
  help: boolean;
  apply: boolean;
  bundleDirectory?: string;
  environmentFile?: string;
};

const HELP = `Usage: pnpm library:import -- --bundle <directory> [--apply]

Verify and plan a DRAFT_IMPORT_ONLY production bundle. Plan mode is the default
and makes no database or Blob connection. --apply additionally requires the
strict production PostgreSQL/private-Blob environment preflight.

Options:
  --bundle <directory>  Verified bundle directory containing bundle.json
  --env-file <path>     Complete ignored production-import environment profile;
                        inherited import/provider values are cleared first
  --apply               Upload WAVs to private quarantine and upsert draft rows
  --help                Show this help

Apply never uploads evidence receipts, stores workstation paths, publishes an
arrangement or revision, confirms synchronization, or creates Daily/pack rows.
`;

export function parseProductionDraftImportArguments(
  values: readonly string[],
): ProductionDraftImportArguments {
  const parsed: ProductionDraftImportArguments = { help: false, apply: false };
  for (let index = 0; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "--apply") {
      parsed.apply = true;
      continue;
    }
    if (argument === "--bundle") {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--bundle requires a directory.");
      if (parsed.bundleDirectory) throw new Error("Pass exactly one --bundle directory.");
      parsed.bundleDirectory = value;
      index += 1;
      continue;
    }
    if (argument === "--env-file") {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--env-file requires a file path.");
      if (parsed.environmentFile) throw new Error("Pass at most one --env-file.");
      parsed.environmentFile = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown production import option: ${argument}`);
  }
  if (!parsed.help && !parsed.bundleDirectory) {
    throw new Error("Pass --bundle <directory>.");
  }
  return parsed;
}

const IMPORT_ENVIRONMENT_NAMES = [
  "NODE_ENV",
  "DATABASE_KIND",
  "MEDIA_STORAGE",
  "PRIVATE_LIBRARY_MODE",
  "VERCEL_ENV",
  "POSTGRES_URL",
  "DATABASE_URL",
  "BLOB_READ_WRITE_TOKEN",
  "VERCEL_OIDC_TOKEN",
  "BLOB_STORE_ID",
] as const;

export async function loadExplicitImportEnvironment(
  filePath: string,
  environment: Record<string, string | undefined> = process.env,
): Promise<void> {
  const values = parseEnv(await readFile(path.resolve(filePath), "utf8"));
  // The dedicated file is a complete import profile. Clear values inherited
  // from .env.local or the parent shell first so credentials/providers from two
  // environments can never be combined accidentally.
  for (const name of IMPORT_ENVIRONMENT_NAMES) {
    delete environment[name];
  }
  for (const name of IMPORT_ENVIRONMENT_NAMES) {
    const value = values[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }
}

function printPlan(result: ProductionDraftImportResult): void {
  const megabytes = result.plan.totalAudioBytes / (1024 * 1024);
  process.stdout.write(
    `Verified bundle ${result.plan.bundleId}: ${result.plan.itemCount} draft item(s), `
      + `${result.plan.assetCount} quarantined WAV(s), ${megabytes.toFixed(1)} MiB.\n`,
  );
  process.stdout.write(
    "Enforced: DRAFT arrangements, unselected/unpublished revisions, quarantined media, no Daily/pack rows, and no evidence-artifact upload.\n",
  );
}

export async function importPrivateLibraryProductionBundleFromCli(
  values: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseProductionDraftImportArguments(values);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  if (arguments_.environmentFile) {
    await loadExplicitImportEnvironment(arguments_.environmentFile);
  }
  const result = await importProductionDraftBundle({
    bundleDirectory: path.resolve(arguments_.bundleDirectory!),
    apply: arguments_.apply,
    environment: process.env,
    createRuntime: async () => {
      const { createProductionDraftImportRuntime } = await import(
        "../src/lib/server/production-draft-import"
      );
      return createProductionDraftImportRuntime();
    },
  });
  printPlan(result);
  if (result.mode === "PLAN") {
    process.stdout.write(
      "Plan only: no database client or Blob client was created. Re-run with --apply only after checking the bundle ID and production environment.\n",
    );
    return;
  }
  process.stdout.write(
    `Apply result: ${result.uploadedAssets} WAV(s) uploaded, ${result.resumedAssets} already verified; `
      + `${result.createdItems} draft item(s) created, ${result.resumedItems} resumed.\n`,
  );
  for (const failure of result.failures) {
    process.stderr.write(`${failure.importKey}: ${failure.message}\n`);
  }
  if (result.failures.length > 0) {
    throw new Error(
      `${result.failures.length} item(s) failed. Successful prior items are safe to resume by running the same command again.`,
    );
  }
  process.stdout.write(
    "Import completed as quarantined drafts. Publication, synchronization confirmation, YouTube refresh, scheduling, and pack membership remain separate admin actions.\n",
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  importPrivateLibraryProductionBundleFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
