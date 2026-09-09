import path from "node:path";

import {
  generatePrivateAudioLibrary,
  resolvePrivateAudioOutputRoot,
  resolvePrivateAudioSourceRoot,
} from "./lib/private-audio-generator";
import { PRIVATE_LIBRARY_SONGS } from "../src/data/private-library";

const argumentsList = process.argv.slice(2);
const valuesFor = (name: string) => argumentsList.flatMap((value, index) =>
  value === name && argumentsList[index + 1] ? [argumentsList[index + 1]] : []);
const firstValue = (name: string) => valuesFor(name)[0];

if (argumentsList.includes("--help")) {
  process.stdout.write(`Usage: pnpm audio:generate:private [options]

Options:
  --slug <slug>          Separate only one song (repeatable)
  --source-root <path>   Source recordings and optional sources.json
  --output-root <path>   Private media output directory
  --context <seconds>    Extra audio on each side for separation (default 4)
  --help                 Show this help

Source files default to <source-root>/<slug>.wav. No recording is downloaded and
there is deliberately no synthesized fallback.
`);
  process.exit(0);
}

const knownSlugs = new Set(PRIVATE_LIBRARY_SONGS.map((song) => song.slug));
const requestedSlugs = valuesFor("--slug");
for (const slug of requestedSlugs) {
  if (!knownSlugs.has(slug as (typeof PRIVATE_LIBRARY_SONGS)[number]["slug"])) {
    throw new Error(`Unknown private-library slug: ${slug}`);
  }
}

const outputRoot = path.resolve(firstValue("--output-root") ?? resolvePrivateAudioOutputRoot());
const sourceRoot = path.resolve(firstValue("--source-root") ?? resolvePrivateAudioSourceRoot());
const contextValue = firstValue("--context");
const contextSeconds = contextValue === undefined ? 4 : Number(contextValue);

generatePrivateAudioLibrary(outputRoot, {
  sourceRoot,
  contextSeconds,
  slugs: requestedSlugs.length > 0
    ? requestedSlugs as (typeof PRIVATE_LIBRARY_SONGS)[number]["slug"][]
    : undefined,
})
  .then((manifest) => {
    const stemCount = manifest.arrangements.reduce(
      (total, arrangement) => total + arrangement.stems.length,
      0,
    );
    process.stdout.write(
      `Separated ${manifest.arrangements.length} private recordings into ${stemCount} aligned PCM stems in ${path.relative(process.cwd(), outputRoot)}.\n`,
    );
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
    process.exitCode = 1;
  });
