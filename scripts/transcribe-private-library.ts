import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parseSymbolicPilotArguments,
  runSymbolicPilot,
} from "../src/lib/catalog/private-library-symbolic-pilot";

const HELP = `Usage: pnpm library:transcribe -- --video-id <YouTube ID> [options]

Creates one isolated 24-second symbolic-transcription pilot. It never updates
the database or replaces the audio currently used by the game.

Required:
  --video-id <id>          Exactly one ID from the local audio inventory

Options:
  --inventory <path>       Inventory (default var/private-library/inventory.v1.json)
  --output-root <path>     Ignored pilot output (default var/private-library/symbolic)
  --model <variant>        MuScriptor small, medium, or large (default small)
  --device <device>        MuScriptor device (default cuda)
  --ffmpeg <command>       ffmpeg executable
  --runner-command <path>  Direct musicue-transcribe-compatible executable
  --help                   Show this help

First use requires access to the selected MuScriptor model on Hugging Face.
The command prints exact sign-in steps if model access is not ready.
`;

export async function transcribePrivateLibraryFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const options = parseSymbolicPilotArguments(argumentsList);
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  const result = await runSymbolicPilot(options);
  process.stdout.write(
    `${result.status === "resumed" ? "Verified existing" : "Created"} symbolic pilot for ${result.manifest.youtubeVideoId}.\n`,
  );
  process.stdout.write(`Output: ${path.relative(process.cwd(), result.destination)}\n`);
  process.stdout.write("The pilot is isolated; game audio and database records were not changed.\n");
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  transcribePrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
