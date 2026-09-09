import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { privateLibraryInventorySchema } from "../src/lib/catalog/private-library-inventory";
import {
  hydratePrivateLibraryYouTubeEvidence,
  type PrivateLibraryYouTubeEvidence,
  validatePrivateLibraryYouTubeApiKey,
} from "../src/lib/server/private-library-youtube-evidence";

const DEFAULT_INPUT = "var/private-library/inventory.v1.json";
const DEFAULT_OUTPUT = "var/private-library/youtube.v1.json";

export type PrivateLibraryYouTubeArguments = {
  help: boolean;
  inputPath: string;
  outputPath: string;
};

export function parsePrivateLibraryYouTubeArguments(
  argumentsList: readonly string[],
): PrivateLibraryYouTubeArguments {
  let help = false;
  let inputPath = DEFAULT_INPUT;
  let outputPath = DEFAULT_OUTPUT;
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--input" || argument === "--output") {
      const value = argumentsList[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${argument} must be followed by a file path.`);
      }
      if (argument === "--input") inputPath = value;
      else outputPath = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown private-library metadata option: ${argument}`);
  }
  return { help, inputPath, outputPath };
}

async function writeEvidenceAtomically(
  filePath: string,
  evidence: PrivateLibraryYouTubeEvidence,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  const serialized = `${JSON.stringify(evidence, null, 2)}\n`;
  await writeFile(temporaryPath, serialized, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    // Same-directory rename is atomic. If the platform cannot replace an
    // existing destination, fail with the old evidence intact.
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function hydratePrivateLibraryYouTubeFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parsePrivateLibraryYouTubeArguments(argumentsList);
  if (parsed.help) {
    process.stdout.write(`Usage: pnpm library:hydrate [options]\n\nHydrates the exact YouTube IDs in the local audio inventory. It stores raw\nData API evidence only and never infers song titles, artists, release years,\nor official status. It does not modify the database or audio files.\n\nOptions:\n  --input <path>   Inventory JSON (default ${DEFAULT_INPUT})\n  --output <path>  Evidence JSON (default ${DEFAULT_OUTPUT})\n  --help           Show this help\n`);
    return;
  }

  const inputPath = path.resolve(parsed.inputPath);
  const outputPath = path.resolve(parsed.outputPath);
  const inventoryBytes = await readFile(inputPath);
  const rawInventory = JSON.parse(inventoryBytes.toString("utf8")) as unknown;
  const inventory = privateLibraryInventorySchema.parse(rawInventory);
  const inventorySha256 = createHash("sha256").update(inventoryBytes).digest("hex");
  const apiKey = validatePrivateLibraryYouTubeApiKey(process.env.YOUTUBE_API_KEY);

  process.stdout.write(
    `Requesting raw YouTube metadata for ${inventory.entries.length} exact video IDs.\n`,
  );
  const evidence = await hydratePrivateLibraryYouTubeEvidence(inventory, {
    apiKey,
    inventorySha256,
  });
  await writeEvidenceAtomically(outputPath, evidence);

  const available = evidence.entries.length - evidence.missingVideoIds.length;
  process.stdout.write(
    `Saved ${available} metadata record${available === 1 ? "" : "s"} to ${path.relative(process.cwd(), outputPath)}.\n`,
  );
  if (evidence.missingVideoIds.length > 0) {
    process.stdout.write(
      `YouTube did not return ${evidence.missingVideoIds.length} requested video ID${evidence.missingVideoIds.length === 1 ? "" : "s"}; they remain explicitly missing.\n`,
    );
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  hydratePrivateLibraryYouTubeFromCli().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Private-library YouTube metadata failed."}\n`,
    );
    process.exitCode = 1;
  });
}
