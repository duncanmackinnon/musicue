import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parseSymbolicRecreationArguments,
  runSymbolicRecreation,
} from "../src/lib/catalog/private-library-symbolic-recreation";

const HELP = `Usage: pnpm library:recreate -- --video-id <YouTube ID> [options]

Creates one clean symbolic recreation from the existing aligned analysis stems.
The default hybrid profile uses Small to identify each role, then lets Medium
refine only safely planned roles. The Small profile is the faster fallback.
Source audio is never copied into the output, and the database/game remain unchanged.

Required:
  --video-id <id>          Exactly one ID from the strict local inventory

Options:
  --inventory <path>       Inventory JSON
  --checkpoint-root <path> Existing separation checkpoints
  --media-root <path>      Media root containing private/ (default var/media)
  --output-root <path>     Isolated output (default var/private-library/recreations)
  --profile <name>         hybrid (default) or small
  --device <device>        auto, cpu, cuda, or cuda:<index> (default cuda)
  --beam-size <1-8>        Set both deterministic beam widths (default 4)
  --small-beam-size <1-8>  Small beam width override
  --medium-beam-size <1-8> Medium beam width override (hybrid only)
  --small-dtype <type>     Small dtype (default float32)
  --medium-dtype <type>    Medium dtype (default float16; hybrid only)
  --cfg-coef <0.1-4>       Classifier-free guidance coefficient (default 1)
  --hybrid-runner-command  Test/development hybrid runner override
  --percussion-rescue-python <path>
                           Opt in to the pinned CPU-only Omnizart drum rescue
  --vocal-rescue-python <path>
                           Opt in to the pinned CPU-only Basic Pitch vocal rescue
  --small-runner-command   Test/development Small runner override
  --renderer-command <p>   Test/development renderer override
  --help                   Show this help

Results are separated under recreations/{hybrid|small}/<video-id>. A Medium-only
refinement failure may use the verified Small result and records why. No other
error can trigger fallback. Every result requires review; this command cannot promote it.
An ambiguous track stops safely and saves a hash-bound offline package. Inspect
it with pnpm library:classification -- show --video-id <id> before retrying.
`;

export async function recreatePrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const options = parseSymbolicRecreationArguments(argumentsList);
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  const result = await runSymbolicRecreation(options);
  process.stdout.write(
    `${result.status === "resumed" ? "Verified existing" : "Created"} ${result.manifest.profile} recreation for ${result.manifest.youtubeVideoId}.\n`,
  );
  process.stdout.write(`Execution: ${result.manifest.execution}\n`);
  if (result.manifest.fallbackReason) {
    process.stdout.write(`Small fallback: ${result.manifest.fallbackReason}\n`);
  }
  process.stdout.write(`Output: ${path.relative(process.cwd(), result.destination)}\n`);
  process.stdout.write(
    "Rendered roles are isolated for listening review; game audio and database records were not changed.\n",
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  recreatePrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
