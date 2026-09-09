import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parseSymbolicAuditionArguments,
  prepareSymbolicRecreationAudition,
} from "../src/lib/catalog/private-library-symbolic-audition";

const HELP = `Usage: pnpm library:audition -- --video-id <YouTube ID> [options]

Verify one completed recreation and create/resume a local progressive-listening
page. Every mix, receipt, and page is bound to the exact current artifact hashes.
This command never approves, publishes, uploads, or changes the database.

Required:
  --video-id <id>          Exactly one 11-character ID

Options:
  --profile <name>         hybrid (default) or small
  --inventory <path>       Default var/private-library/inventory.v1.json
  --checkpoint-root <path> Default var/media/private/checkpoints
  --media-root <path>      Default var/media
  --recreation-root <path> Default var/private-library/recreations
  --output-root <path>     Default var/private-library/auditions
  --help                   Show this help
`;

export async function auditionPrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseSymbolicAuditionArguments(argumentsList);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  const result = await prepareSymbolicRecreationAudition(arguments_);
  process.stdout.write(
    `${result.status === "created" ? "Created" : "Verified existing"} progressive audition with ${result.receipt.mixes.length} prefix mix(es).\n`,
  );
  process.stdout.write(`Review page: ${path.resolve(result.pagePath)}\n`);
  process.stdout.write(`Artifact fingerprint: ${result.receipt.auditionFingerprint}\n`);
  process.stdout.write("No review decision, database record, upload, or publication was changed.\n");
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  auditionPrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
