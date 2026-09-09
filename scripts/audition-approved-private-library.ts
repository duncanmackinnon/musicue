import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parseApprovedAuditionArguments,
  prepareApprovedSymbolicAuditions,
} from "../src/lib/catalog/private-library-approved-audition";

const HELP = `Usage: pnpm library:audition:approved -- [options]

Sequentially verify already-completed hybrid recreations for every APPROVED
entry in the current reviewed catalogue, create/resume their progressive local
listening pages, and write one local index. Missing recreations are skipped.
This command cannot invoke model inference or reconstruction.

Options:
  --reviewed <path>        Default var/private-library/reviewed.v1.json
  --inventory <path>       Default var/private-library/inventory.v1.json
  --checkpoint-root <path> Default var/media/private/checkpoints
  --media-root <path>      Default var/media
  --recreation-root <path> Default var/private-library/recreations
  --output-root <path>     Default var/private-library/auditions
  --help                   Show this help
`;

export async function auditionApprovedPrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseApprovedAuditionArguments(argumentsList);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  const result = await prepareApprovedSymbolicAuditions(arguments_);
  for (const entry of result.entries) {
    process.stdout.write(
      `${entry.status === "created" ? "Created" : "Verified"}: ${entry.title} — ${entry.artist} (${entry.videoId})\n`,
    );
  }
  for (const skipped of result.skipped) {
    process.stdout.write(
      `Skipped missing hybrid recreation: ${skipped.title} — ${skipped.artist} (${skipped.videoId})\n`,
    );
  }
  for (const failure of result.failures) {
    process.stderr.write(
      `Failed ${failure.videoId} (${failure.title} — ${failure.artist}): ${failure.message}\n`,
    );
  }
  process.stdout.write(
    `Audition queue: ${result.entries.length}/${result.approvedCount} ready, ${result.skipped.length} missing, ${result.failures.length} invalid.\n`,
  );
  process.stdout.write(`Review index: ${path.resolve(result.indexPath)}\n`);
  process.stdout.write("No inference, review decision, database record, network resource, upload, or publication was changed.\n");
  if (result.failures.length > 0) process.exitCode = 1;
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  auditionApprovedPrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
