import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { privateLibraryIdentitySuggestionsSchema } from "../src/lib/catalog/private-library-identity-suggestions";
import { buildExactPrivateLibraryReviews } from "../src/lib/catalog/private-library-auto-review";
import { privateLibraryMusicBrainzEvidenceSchema } from "../src/lib/catalog/private-library-musicbrainz-evidence";
import { reviewedYouTubeCorpusFileSchema } from "../src/lib/catalog/youtube-corpus";
import { privateLibraryYouTubeEvidenceSchema } from "../src/lib/server/private-library-youtube-evidence";

const DEFAULT_SUGGESTIONS = "var/private-library/identity-suggestions.v1.json";
const DEFAULT_YOUTUBE = "var/private-library/youtube.v1.json";
const DEFAULT_RELEASE_EVIDENCE = "var/private-library/release-evidence.v1.json";
const DEFAULT_OUTPUT = "var/private-library/reviewed.v1.json";

function valueAfter(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a path.`);
  return value;
}

async function optionalReviewedFile(filePath: string) {
  try {
    return reviewedYouTubeCorpusFileSchema.parse(
      JSON.parse(await readFile(filePath, "utf8")) as unknown,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeAtomically(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function approveExactPrivateLibraryFromCli(
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`Usage: pnpm library:approve-exact [options]\n\nApproves only exact title-and-artist agreements across the source filename,\ncurrent selected-video identity, Apple catalogue identity, and MusicBrainz\noriginal-release evidence. Ambiguous entries stay unresolved and excluded.\n\nOptions:\n  --suggestions <path>       Suggestions JSON (default ${DEFAULT_SUGGESTIONS})\n  --youtube <path>           Selected-video evidence JSON (default ${DEFAULT_YOUTUBE})\n  --release-evidence <path>  MusicBrainz evidence JSON (default ${DEFAULT_RELEASE_EVIDENCE})\n  --output <path>            Reviewed JSON (default ${DEFAULT_OUTPUT})\n  --help                     Show this help\n`);
    return;
  }
  const known = new Set(["--suggestions", "--youtube", "--release-evidence", "--output"]);
  for (let index = 0; index < args.length; index += 1) {
    if (!known.has(args[index] ?? "")) {
      throw new Error(`Unknown exact-review option: ${args[index]}`);
    }
    index += 1;
  }
  const suggestionsPath = path.resolve(valueAfter(args, "--suggestions") ?? DEFAULT_SUGGESTIONS);
  const youtubePath = path.resolve(valueAfter(args, "--youtube") ?? DEFAULT_YOUTUBE);
  const releaseEvidencePath = path.resolve(
    valueAfter(args, "--release-evidence") ?? DEFAULT_RELEASE_EVIDENCE,
  );
  const outputPath = path.resolve(valueAfter(args, "--output") ?? DEFAULT_OUTPUT);
  const [suggestionsBytes, youtubeBytes, releaseEvidenceBytes, existing] = await Promise.all([
    readFile(suggestionsPath, "utf8"),
    readFile(youtubePath, "utf8"),
    readFile(releaseEvidencePath, "utf8"),
    optionalReviewedFile(outputPath),
  ]);
  const result = buildExactPrivateLibraryReviews({
    suggestions: privateLibraryIdentitySuggestionsSchema.parse(
      JSON.parse(suggestionsBytes) as unknown,
    ),
    identitySuggestionsSha256: createHash("sha256")
      .update(suggestionsBytes, "utf8")
      .digest("hex"),
    youtubeEvidence: privateLibraryYouTubeEvidenceSchema.parse(
      JSON.parse(youtubeBytes) as unknown,
    ),
    youtubeEvidenceSha256: createHash("sha256")
      .update(youtubeBytes, "utf8")
      .digest("hex"),
    musicBrainzEvidence: privateLibraryMusicBrainzEvidenceSchema.parse(
      JSON.parse(releaseEvidenceBytes) as unknown,
    ),
    existing,
  });
  await writeAtomically(outputPath, result.reviewed);
  process.stdout.write(
    `Exact review: ${result.approved} newly approved, ${result.preserved} preserved, ${result.unresolved.length} unresolved.\n`,
  );
  const reasonCounts = new Map<string, number>();
  for (const entry of result.unresolved) {
    reasonCounts.set(entry.reason, (reasonCounts.get(entry.reason) ?? 0) + 1);
  }
  for (const [reason, count] of [...reasonCounts].sort()) {
    process.stdout.write(`- ${reason}: ${count}\n`);
  }
  process.stdout.write(`Reviewed file: ${path.relative(process.cwd(), outputPath)}\n`);
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;
if (invokedPath === import.meta.url) {
  approveExactPrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
