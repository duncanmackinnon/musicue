import path from "node:path";

import {
  SourceAudioInventoryError,
  buildSourceAudioInventory,
  writeSourceAudioInventoryAtomic,
} from "./lib/source-audio-inventory";

const valueAfter = (args: readonly string[], flag: string): string | undefined => {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
};

const main = async () => {
  const args = process.argv.slice(2);
  const sourceArgument = valueAfter(args, "--source") ?? "var/source-audio/private";
  const outputArgument =
    valueAfter(args, "--output") ?? "var/private-library/inventory.v1.json";
  const sourceRoot = path.resolve(process.cwd(), sourceArgument);
  const outputPath = path.resolve(process.cwd(), outputArgument);
  const inventory = await buildSourceAudioInventory({
    sourceRoot,
    displaySourceRoot: path.relative(process.cwd(), sourceRoot),
  });
  const result = await writeSourceAudioInventoryAtomic(outputPath, inventory);
  const totalBytes = inventory.entries.reduce(
    (sum, entry) => sum + entry.source.bytes,
    0,
  );

  console.log(
    `${result === "unchanged" ? "Verified" : "Inventoried"} ${inventory.entries.length} source audio files (${totalBytes.toLocaleString("en-US")} bytes).`,
  );
  console.log(`Manifest: ${path.relative(process.cwd(), outputPath)}`);
  console.log("Status: awaiting authoritative metadata; no catalogue records were created.");
};

main().catch((error: unknown) => {
  if (error instanceof SourceAudioInventoryError) {
    console.error(error.message);
    for (const issue of error.issues) {
      console.error(`- ${issue.relativePath}: ${issue.message}`);
    }
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exitCode = 1;
});
