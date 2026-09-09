import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  approveMidiClassificationReview,
  findMidiClassificationReviews,
  formatMidiClassificationReview,
} from "../src/lib/catalog/private-library-midi-classification-review";
import { prepareSymbolicMultipassSource } from "../src/lib/catalog/private-library-symbolic-multipass";
import {
  parseSymbolicRecreationArguments,
  symbolicRecreationInputFingerprint,
} from "../src/lib/catalog/private-library-symbolic-recreation";

const HELP = `Usage: pnpm library:classification -- <list|show|approve> [options]

Offline, review-only handling for MIDI tracks that the deterministic renderer
refused to classify. This command never runs a model or renderer, contacts the
network, opens a database, changes game audio, uploads, schedules, or publishes.

Commands:
  list                         List every saved classification review package
  show --video-id ID           Show exact tracks, programs, channels, candidates,
                               evidence, and all binding hashes for the current input
  approve --video-id ID        Record one immutable explicit role decision

Approve options:
  --reviewed-by <name>         Human reviewer (required)
  --assign <track>=<role>      Repeat for every unresolved track; roles are limited
                               to those displayed by show
  --subject-sha256 <digest>    Select one exact subject if multiple current packages exist

Recreation options accepted by show/approve:
  --profile <hybrid|small>     Default hybrid
  --inventory <path>           Current strict inventory
  --checkpoint-root <path>     Current separation checkpoints
  --media-root <path>          Media root containing private/
  --output-root <path>         Recreation root
  --device, --beam-size, --small-beam-size, --medium-beam-size,
  --small-dtype, --medium-dtype, and --cfg-coef must match the recreation.
`;

type ReviewArguments = {
  command: "list" | "show" | "approve";
  reviewedBy?: string;
  subjectSha256?: string;
  assignments: Map<number, "drums" | "bass" | "accompaniment" | "lead">;
  recreationArguments: string[];
};

function parseReviewArguments(argumentsList: readonly string[]): ReviewArguments {
  const [commandValue, ...rest] = argumentsList;
  if (commandValue === undefined || commandValue === "--help" || commandValue === "-h") {
    throw Object.assign(new Error(HELP), { help: true });
  }
  if (commandValue !== "list" && commandValue !== "show" && commandValue !== "approve") {
    throw new Error(`Unknown classification review command: ${commandValue}`);
  }
  const recreationArguments: string[] = [];
  const assignments = new Map<number, "drums" | "bass" | "accompaniment" | "lead">();
  let reviewedBy: string | undefined;
  let subjectSha256: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index]!;
    if (argument === "--reviewed-by" || argument === "--subject-sha256" || argument === "--assign") {
      const value = rest[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
      index += 1;
      if (argument === "--reviewed-by") {
        reviewedBy = value;
      } else if (argument === "--subject-sha256") {
        if (!/^[a-f\d]{64}$/u.test(value)) throw new Error("--subject-sha256 must be a lowercase SHA-256 digest.");
        subjectSha256 = value;
      } else {
        const match = /^(\d+)=(drums|bass|accompaniment|lead)$/u.exec(value);
        if (!match) throw new Error("--assign must use <track>=<drums|bass|accompaniment|lead>.");
        const track = Number(match[1]);
        if (assignments.has(track)) throw new Error(`Track ${track} was assigned more than once.`);
        assignments.set(track, match[2] as "drums" | "bass" | "accompaniment" | "lead");
      }
    } else {
      recreationArguments.push(argument);
      const next = rest[index + 1];
      if (argument.startsWith("--") && next && !next.startsWith("--")) {
        recreationArguments.push(next);
        index += 1;
      }
    }
  }
  return { command: commandValue, reviewedBy, subjectSha256, assignments, recreationArguments };
}

async function currentReviews(parsed: ReviewArguments) {
  const recreation = parseSymbolicRecreationArguments(parsed.recreationArguments);
  if (!recreation.videoId) throw new Error("--video-id is required for show and approve.");
  const prepared = await prepareSymbolicMultipassSource({
    videoId: recreation.videoId,
    inventoryPath: recreation.inventoryPath,
    checkpointRoot: recreation.checkpointRoot,
    mediaRoot: recreation.mediaRoot,
  });
  const inputFingerprint = symbolicRecreationInputFingerprint({
    videoId: recreation.videoId,
    sourceSha256: prepared.source.sha256,
    checkpointFingerprint: prepared.checkpoint.inputFingerprint,
    stems: prepared.stems,
    settings: recreation.settings,
  });
  const classifierPath = path.join(
    prepared.projectRoot,
    "tools",
    "symbolic-recreation",
    "symbolic_recreation",
    "midi_roles.py",
  );
  const classifierSha256 = createHash("sha256")
    .update(await readFile(classifierPath))
    .digest("hex");
  const profileRoot = path.resolve(
    prepared.projectRoot,
    recreation.outputRoot,
    recreation.settings.profile,
  );
  let reviews = await findMidiClassificationReviews({
    profileRoot,
    videoId: recreation.videoId,
    recreationInputFingerprint: inputFingerprint,
    classifierSha256,
  });
  if (parsed.subjectSha256) {
    reviews = reviews.filter((review) =>
      review.receipt.subject_sha256 === parsed.subjectSha256);
  }
  if (reviews.length === 0) {
    throw new Error(
      `No current classification review exists for ${recreation.videoId}. `
      + "Retry library:recreate after the active batch finishes.",
    );
  }
  if (reviews.length > 1) {
    throw new Error(
      `Multiple current reviews exist for ${recreation.videoId}; rerun with `
      + "--subject-sha256 using one exact digest from list.",
    );
  }
  return reviews[0]!;
}

export async function reviewMidiClassificationFromCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  let parsed: ReviewArguments;
  try {
    parsed = parseReviewArguments(argumentsList);
  } catch (error) {
    if ((error as { help?: unknown }).help) {
      process.stdout.write(HELP);
      return;
    }
    throw error;
  }
  if (parsed.command === "list") {
    // Reuse the recreation option parser while deliberately allowing a corpus-wide
    // listing with no --video-id. `--help` only suppresses that parser's ID requirement.
    const recreation = parseSymbolicRecreationArguments([
      "--help",
      ...parsed.recreationArguments,
    ]);
    const profileRoot = path.resolve(
      process.cwd(),
      recreation.outputRoot,
      recreation.settings.profile,
    );
    const reviews = await findMidiClassificationReviews({ profileRoot });
    if (reviews.length === 0) {
      process.stdout.write("No saved MIDI classification reviews.\n");
      return;
    }
    for (const review of reviews) {
      process.stdout.write(
        `${review.context.youtubeVideoId}  ${review.resolution ? "APPROVED" : "NEEDS_REVIEW"}  `
        + `${review.receipt.subject_sha256}\n`,
      );
    }
    return;
  }

  const review = await currentReviews(parsed);
  process.stdout.write(formatMidiClassificationReview(review));
  process.stdout.write(`Review package: ${review.directory}\n`);
  if (parsed.command === "show") {
    const unresolved = review.receipt.classification.tracks.filter(
      (track) => track.assigned_role === null,
    );
    if (!review.resolution && unresolved.every((track) => track.candidates.length > 0)) {
      const templates = unresolved.map((track) =>
        `--assign ${track.index}=<${track.candidates.join("|")}>`).join(" ");
      process.stdout.write(
        `Approval template:\npnpm library:classification -- approve --video-id ${review.context.youtubeVideoId} `
        + `--subject-sha256 ${review.receipt.subject_sha256} --reviewed-by "Duncan" ${templates}\n`,
      );
    }
    return;
  }

  if (!parsed.reviewedBy) throw new Error("approve requires --reviewed-by.");
  if (parsed.assignments.size === 0) throw new Error("approve requires at least one --assign.");
  const result = await approveMidiClassificationReview({
    directory: review.directory,
    reviewedBy: parsed.reviewedBy,
    assignments: parsed.assignments,
  });
  process.stdout.write(`Recorded immutable resolution: ${result.path}\n`);
  process.stdout.write(
    `Retry: pnpm library:recreate -- --video-id ${review.context.youtubeVideoId}\n`,
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  reviewMidiClassificationFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
