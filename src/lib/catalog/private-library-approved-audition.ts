import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  prepareSymbolicRecreationAudition,
  type SymbolicAuditionArguments,
} from "./private-library-symbolic-audition";
import { symbolicRecreationManifestSchema } from "./private-library-symbolic-recreation";
import {
  reviewedYouTubeCorpusFileSchema,
  type ReviewedYouTubeCorpusRecord,
} from "./youtube-corpus";

const FAILURE_MESSAGE_LIMIT = 400;

type ApprovedReview = Extract<
  ReviewedYouTubeCorpusRecord,
  { decision: "APPROVED" }
>;

export type ApprovedAuditionArguments = {
  help: boolean;
  reviewedPath: string;
  inventoryPath: string;
  checkpointRoot: string;
  mediaRoot: string;
  recreationRoot: string;
  outputRoot: string;
};

export type ApprovedAuditionEntry = {
  videoId: string;
  title: string;
  artist: string;
  status: "created" | "resumed";
  pagePath: string;
};

export type ApprovedAuditionSkip = {
  videoId: string;
  title: string;
  artist: string;
  reason: "MISSING_HYBRID_RECREATION";
};

export type ApprovedAuditionFailure = {
  videoId: string;
  title: string;
  artist: string;
  message: string;
};

export type ApprovedAuditionBatchResult = {
  approvedCount: number;
  entries: ApprovedAuditionEntry[];
  skipped: ApprovedAuditionSkip[];
  failures: ApprovedAuditionFailure[];
  indexPath: string;
};

export function parseApprovedAuditionArguments(
  argumentsList: readonly string[],
): ApprovedAuditionArguments {
  const parsed: ApprovedAuditionArguments = {
    help: false,
    reviewedPath: "var/private-library/reviewed.v1.json",
    inventoryPath: "var/private-library/inventory.v1.json",
    checkpointRoot: "var/media/private/checkpoints",
    mediaRoot: "var/media",
    recreationRoot: "var/private-library/recreations",
    outputRoot: "var/private-library/auditions",
  };
  const fields = new Map<string, keyof Omit<ApprovedAuditionArguments, "help">>([
    ["--reviewed", "reviewedPath"],
    ["--inventory", "inventoryPath"],
    ["--checkpoint-root", "checkpointRoot"],
    ["--media-root", "mediaRoot"],
    ["--recreation-root", "recreationRoot"],
    ["--output-root", "outputRoot"],
  ]);
  const seenOptions = new Set<string>();
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    const field = fields.get(argument ?? "");
    if (!field) throw new Error(`Unknown approved-audition option: ${argument}`);
    if (seenOptions.has(argument!)) {
      throw new Error(`Pass ${argument} at most once.`);
    }
    seenOptions.add(argument!);
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a path.`);
    parsed[field] = value;
    index += 1;
  }
  return parsed;
}

export async function inspectCompletedHybridRecreation(input: {
  projectRoot: string;
  recreationRoot: string;
  videoId: string;
}): Promise<"READY" | "MISSING"> {
  const recreationRoot = path.resolve(input.projectRoot, input.recreationRoot);
  const hybridRoot = path.join(recreationRoot, "hybrid");
  const directory = path.join(hybridRoot, input.videoId);
  for (const [candidate, label] of [
    [recreationRoot, "recreation root"],
    [hybridRoot, "hybrid recreation root"],
  ] as const) {
    const parentFacts = await lstat(candidate).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (!parentFacts) return "MISSING";
    if (parentFacts.isSymbolicLink() || !parentFacts.isDirectory()) {
      throw new Error(`The ${label} must be a real local directory.`);
    }
  }
  const facts = await lstat(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!facts) return "MISSING";
  if (facts.isSymbolicLink() || !facts.isDirectory()) {
    throw new Error("The hybrid recreation path must be a real local directory.");
  }
  const relative = path.relative(await realpath(hybridRoot), await realpath(directory));
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The hybrid recreation escaped its expected local root.");
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path.join(directory, "orchestration.json"), "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("The hybrid recreation has no completed orchestration receipt.");
    }
    if (error instanceof SyntaxError) {
      throw new Error("The hybrid recreation orchestration receipt is invalid JSON.");
    }
    throw error;
  }
  const manifest = symbolicRecreationManifestSchema.parse(value);
  if (manifest.youtubeVideoId !== input.videoId || manifest.profile !== "hybrid") {
    throw new Error("The hybrid recreation receipt does not match its reviewed video ID.");
  }
  return "READY";
}

function boundedFailureMessage(error: unknown): string {
  const original = error instanceof Error ? error.message : String(error);
  const normalized = original.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim()
    || "Unknown local audition failure.";
  return normalized.length <= FAILURE_MESSAGE_LIMIT
    ? normalized
    : `${normalized.slice(0, FAILURE_MESSAGE_LIMIT - 1)}…`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function posixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join("/");
}

async function assertReviewPageWithinOutput(
  hybridOutputRoot: string,
  pagePath: string,
): Promise<string> {
  const resolvedPage = path.resolve(pagePath);
  const relative = path.relative(hybridOutputRoot, resolvedPage);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Generated review page escaped the local hybrid audition directory.");
  }
  const pageFacts = await lstat(resolvedPage);
  if (pageFacts.isSymbolicLink() || !pageFacts.isFile()) {
    throw new Error("Generated review page must be a real local file.");
  }
  const realRelative = path.relative(
    await realpath(hybridOutputRoot),
    await realpath(resolvedPage),
  );
  if (
    !realRelative
    || realRelative === ".."
    || realRelative.startsWith(`..${path.sep}`)
    || path.isAbsolute(realRelative)
  ) {
    throw new Error("Generated review page escaped the real local audition directory.");
  }
  return resolvedPage;
}

async function rejectSymlinkIfPresent(directory: string, label: string): Promise<void> {
  const facts = await lstat(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (facts?.isSymbolicLink()) throw new Error(`${label} may not be a symbolic link.`);
  if (facts && !facts.isDirectory()) throw new Error(`${label} must be a directory.`);
}

export async function writeApprovedAuditionIndexAtomically(
  indexPath: string,
  page: string,
  dependencies: { renameFile?: typeof rename } = {},
): Promise<void> {
  const temporaryPath = path.join(
    path.dirname(indexPath),
    `.index.${process.pid}.${randomUUID()}.tmp`,
  );
  await writeFile(temporaryPath, page, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    await (dependencies.renameFile ?? rename)(temporaryPath, indexPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export function buildApprovedAuditionIndex(input: {
  approvedCount: number;
  entries: readonly (ApprovedAuditionEntry & { href: string })[];
  skippedCount: number;
  failureCount: number;
}): string {
  const cards = input.entries.length > 0
    ? input.entries.map((entry, index) => `
      <li>
        <a href="${escapeHtml(entry.href)}">
          <span class="number">${index + 1}</span>
          <span><strong>${escapeHtml(entry.title)}</strong><small>${escapeHtml(entry.artist)}</small></span>
          <span class="state">${entry.status === "created" ? "Ready" : "Verified"}</span>
        </a>
      </li>`).join("")
    : "<li class=\"empty\">No verified hybrid recreations are ready to audition yet.</li>";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MusiCue approved-catalogue auditions</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #09100f; color: #eefaf5; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: radial-gradient(circle at top, #18352e, #09100f 42rem); }
    main { width: min(58rem, calc(100% - 2rem)); margin: 0 auto; padding: 3rem 0 5rem; }
    .badge { display: inline-block; padding: .45rem .7rem; border: 1px solid #407669; border-radius: 999px; color: #9de4cf; }
    h1 { margin: 1rem 0 .5rem; font-size: clamp(2rem, 7vw, 4rem); line-height: 1; }
    .lede, .summary { color: #b7c9c3; line-height: 1.6; }
    .notice { margin: 1.5rem 0; padding: 1rem; border-left: .25rem solid #ffc45c; background: #2a2417; color: #ffe0a6; }
    ul { display: grid; gap: .75rem; padding: 0; margin: 2rem 0 0; list-style: none; }
    li { border: 1px solid #29463f; border-radius: 1rem; background: #101b19; }
    li a { display: grid; grid-template-columns: auto 1fr auto; gap: 1rem; align-items: center; min-height: 4.5rem; padding: 1rem; color: inherit; text-decoration: none; }
    li a:hover, li a:focus-visible { border-radius: 1rem; outline: .2rem solid #52d8e7; outline-offset: .15rem; }
    .number { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; background: #203b35; color: #9de4cf; font-weight: 700; }
    strong, small { display: block; }
    small { margin-top: .2rem; color: #a9bdb7; }
    .state { color: #ffc45c; font-size: .85rem; }
    .empty { padding: 1.25rem; color: #b7c9c3; }
  </style>
</head>
<body>
  <main>
    <span class="badge">Local review queue</span>
    <h1>Approved-catalogue auditions</h1>
    <p class="lede">Open each song and listen to every progressively revealed layer in order.</p>
    <p class="notice"><strong>Listening only:</strong> this index does not approve, reconstruct, upload, publish, use the network, or change any database record.</p>
    <p class="summary">${input.entries.length} ready from ${input.approvedCount} approved catalogue entries · ${input.skippedCount} missing recreation · ${input.failureCount} invalid</p>
    <ul>${cards}
    </ul>
  </main>
</body>
</html>
`;
}

type PreparedEntry = {
  status: "created" | "resumed";
  pagePath: string;
};

export type ApprovedAuditionDependencies = {
  inspectRecreation?: typeof inspectCompletedHybridRecreation;
  prepareAudition?: (
    arguments_: SymbolicAuditionArguments,
    options: { projectRoot: string },
  ) => Promise<PreparedEntry>;
};

export async function prepareApprovedSymbolicAuditions(
  arguments_: ApprovedAuditionArguments,
  options: { projectRoot?: string; dependencies?: ApprovedAuditionDependencies } = {},
): Promise<ApprovedAuditionBatchResult> {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const reviewedPath = path.resolve(projectRoot, arguments_.reviewedPath);
  const reviewed = reviewedYouTubeCorpusFileSchema.parse(
    JSON.parse(await readFile(reviewedPath, "utf8")) as unknown,
  );
  const approved = reviewed.records.filter(
    (record): record is ApprovedReview => record.decision === "APPROVED",
  );
  const inspectRecreation = options.dependencies?.inspectRecreation
    ?? inspectCompletedHybridRecreation;
  const prepareAudition = options.dependencies?.prepareAudition
    ?? prepareSymbolicRecreationAudition;
  const hybridOutputRoot = path.resolve(projectRoot, arguments_.outputRoot, "hybrid");
  const indexDirectory = path.join(hybridOutputRoot, "approved");
  const entries: ApprovedAuditionEntry[] = [];
  const skipped: ApprovedAuditionSkip[] = [];
  const failures: ApprovedAuditionFailure[] = [];

  await rejectSymlinkIfPresent(path.resolve(projectRoot, arguments_.outputRoot), "Audition output root");
  await rejectSymlinkIfPresent(hybridOutputRoot, "Hybrid audition output root");

  for (const review of approved) {
    const identity = {
      videoId: review.identity.videoId,
      title: review.song.title,
      artist: review.song.artist,
    };
    try {
      const readiness = await inspectRecreation({
        projectRoot,
        recreationRoot: arguments_.recreationRoot,
        videoId: identity.videoId,
      });
      if (readiness === "MISSING") {
        skipped.push({ ...identity, reason: "MISSING_HYBRID_RECREATION" });
        continue;
      }
      const result = await prepareAudition({
        help: false,
        videoId: identity.videoId,
        profile: "hybrid",
        inventoryPath: arguments_.inventoryPath,
        checkpointRoot: arguments_.checkpointRoot,
        mediaRoot: arguments_.mediaRoot,
        recreationRoot: arguments_.recreationRoot,
        outputRoot: arguments_.outputRoot,
      }, { projectRoot });
      const pagePath = await assertReviewPageWithinOutput(hybridOutputRoot, result.pagePath);
      entries.push({ ...identity, status: result.status, pagePath });
    } catch (error) {
      failures.push({ ...identity, message: boundedFailureMessage(error) });
    }
  }

  await rejectSymlinkIfPresent(indexDirectory, "Approved audition index directory");
  await mkdir(indexDirectory, { recursive: true });
  const indexPath = path.join(indexDirectory, "index.html");
  const page = buildApprovedAuditionIndex({
    approvedCount: approved.length,
    entries: entries.map((entry) => ({
      ...entry,
      href: posixRelative(indexDirectory, entry.pagePath),
    })),
    skippedCount: skipped.length,
    failureCount: failures.length,
  });
  const existingIndex = await lstat(indexPath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (existingIndex?.isSymbolicLink() || (existingIndex && !existingIndex.isFile())) {
    throw new Error("Approved audition index must be a real local file.");
  }
  await writeApprovedAuditionIndexAtomically(indexPath, page);
  return { approvedCount: approved.length, entries, skipped, failures, indexPath };
}
