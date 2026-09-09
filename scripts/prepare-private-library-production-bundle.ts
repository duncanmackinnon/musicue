import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  buildProductionDraftBundle,
  planProductionDraftBundle,
  recordProductionAudioReview,
  verifyProductionDraftBundle,
  writeProductionReadinessReport,
  type ProductionBundleOptions,
} from "../src/lib/catalog/private-library-production-bundle";

type Command = "audit" | "build" | "review" | "verify";

type Arguments = ProductionBundleOptions & {
  command: Command;
  help: boolean;
  readinessPath: string;
  bundlePath?: string;
  youtubeVideoId?: string;
  reviewedBy?: string;
  decision?: "APPROVED" | "REJECTED";
  confirmProgressiveListen: boolean;
  reason?: string;
  note?: string;
};

const HELP = `Usage: pnpm library:bundle -- <audit|build|review|verify> [options]

Offline-only production catalogue staging. This command never opens a database
connection, contacts YouTube, uploads Blob objects, publishes, schedules, or
creates pack items.

Commands:
  audit    Verify available hybrid artifacts and write a readiness report
  review   Record one immutable, hash-bound listening decision
  build    Create/resume a self-contained DRAFT_IMPORT_ONLY bundle
  verify   Verify the manifest, normalized receipt digests, and every included
           MIDI and WAV byte in a bundle

Common options:
  --inventory <path>       Default var/private-library/inventory.v1.json
  --reviewed <path>        Default var/private-library/reviewed.v1.json
  --youtube <path>         Default var/private-library/youtube.v1.json
  --suggestions <path>     Default var/private-library/identity-suggestions.v1.json
  --release-evidence <path>
                           Default var/private-library/release-evidence.v1.json
  --audio-reviews <path>   Default var/private-library/audio-reviews.v1.json
  --rights <path>          Default var/private-library/production-rights.v1.json
  --toolchain-acknowledgement <path>
                           Default var/private-library/production-toolchain-acknowledgement.v1.json
  --recreations <path>     Default var/private-library/recreations/hybrid
  --output-root <path>     Default var/private-library/production-bundles
  --readiness <path>       Default var/private-library/production-readiness.v1.json

Review options:
  --video-id <id>          Exact 11-character YouTube ID
  --reviewed-by <name>     Human reviewer recorded in the audit trail
  --decision <value>       approved or rejected
  --confirm-progressive-listen
                            Required for approval; confirms all progressive mixes
                            were heard and synchronization was checked
  --reason <text>          Required for rejection
  --note <text>            Optional approval note

Verify options:
  --bundle <directory>     Bundle directory containing bundle.json

Raw workstation receipts are not copied into distributable bundles; their exact
byte counts and SHA-256 digests remain bound into normalized provenance.

Bundles remain drafts with quarantined media. A live YouTube refresh, an admin
synchronization confirmation, rights evidence, and normal publication validation
remain mandatory after any later import. Bundle creation also requires the local
noncommercial draft-staging toolchain acknowledgement described in the README;
that acknowledgement never authorizes public use.
`;

export function parseProductionBundleArguments(values: readonly string[]): Arguments {
  let index = 0;
  const first = values[0];
  const command: Command = first && !first.startsWith("--")
    ? (first as Command)
    : "audit";
  if (!(["audit", "build", "review", "verify"] as string[]).includes(command)) {
    throw new Error(`Unknown production bundle command: ${first}`);
  }
  if (first === command) index = 1;
  const parsed: Arguments = {
    command,
    help: false,
    readinessPath: "var/private-library/production-readiness.v1.json",
    confirmProgressiveListen: false,
  };
  const pathOptions: Record<string, keyof ProductionBundleOptions | "readinessPath" | "bundlePath"> = {
    "--inventory": "inventoryPath",
    "--reviewed": "reviewedPath",
    "--youtube": "youtubeEvidencePath",
    "--suggestions": "identitySuggestionsPath",
    "--release-evidence": "releaseEvidencePath",
    "--audio-reviews": "audioReviewsPath",
    "--rights": "rightsPath",
    "--toolchain-acknowledgement": "toolchainAcknowledgementPath",
    "--recreations": "recreationRoot",
    "--output-root": "outputRoot",
    "--readiness": "readinessPath",
    "--bundle": "bundlePath",
  };
  for (; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "--confirm-progressive-listen") {
      parsed.confirmProgressiveListen = true;
      continue;
    }
    const field = pathOptions[argument];
    if (field) {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a path.`);
      (parsed as unknown as Record<string, unknown>)[field] = value;
      index += 1;
      continue;
    }
    const value = values[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
    if (argument === "--video-id") parsed.youtubeVideoId = value;
    else if (argument === "--reviewed-by") parsed.reviewedBy = value;
    else if (argument === "--decision") {
      const normalized = value.toLocaleUpperCase("en-US");
      if (normalized !== "APPROVED" && normalized !== "REJECTED") {
        throw new Error("--decision must be approved or rejected.");
      }
      parsed.decision = normalized;
    } else if (argument === "--reason") parsed.reason = value;
    else if (argument === "--note") parsed.note = value;
    else throw new Error(`Unknown production bundle option: ${argument}`);
    index += 1;
  }
  if (!parsed.help && command === "review") {
    if (!parsed.youtubeVideoId || !parsed.reviewedBy || !parsed.decision) {
      throw new Error("review requires --video-id, --reviewed-by, and --decision.");
    }
    if (parsed.decision === "APPROVED" && !parsed.confirmProgressiveListen) {
      throw new Error("Approval requires --confirm-progressive-listen.");
    }
    if (parsed.decision === "REJECTED" && !parsed.reason) {
      throw new Error("Rejection requires --reason.");
    }
  }
  if (!parsed.help && command === "verify" && !parsed.bundlePath) {
    throw new Error("verify requires --bundle <directory>.");
  }
  return parsed;
}

function bundleOptions(arguments_: Arguments): ProductionBundleOptions {
  return {
    inventoryPath: arguments_.inventoryPath,
    reviewedPath: arguments_.reviewedPath,
    youtubeEvidencePath: arguments_.youtubeEvidencePath,
    identitySuggestionsPath: arguments_.identitySuggestionsPath,
    releaseEvidencePath: arguments_.releaseEvidencePath,
    audioReviewsPath: arguments_.audioReviewsPath,
    rightsPath: arguments_.rightsPath,
    toolchainAcknowledgementPath: arguments_.toolchainAcknowledgementPath,
    recreationRoot: arguments_.recreationRoot,
    outputRoot: arguments_.outputRoot,
  };
}

export async function preparePrivateLibraryProductionBundleFromCli(
  values: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseProductionBundleArguments(values);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  if (arguments_.command === "verify") {
    const directory = path.resolve(arguments_.bundlePath!);
    const manifest = await verifyProductionDraftBundle(directory);
    process.stdout.write(`Verified ${manifest.items.length} draft import item(s) in ${directory}.\n`);
    process.stdout.write("No database connection or network request was made.\n");
    return;
  }
  if (arguments_.command === "review") {
    const result = await recordProductionAudioReview({
      ...bundleOptions(arguments_),
      youtubeVideoId: arguments_.youtubeVideoId!,
      reviewedBy: arguments_.reviewedBy!,
      decision: arguments_.decision!,
      progressivePlaybackReviewed: arguments_.confirmProgressiveListen,
      synchronizationConfirmed: arguments_.confirmProgressiveListen,
      reason: arguments_.reason,
      note: arguments_.note,
    });
    process.stdout.write(`Recorded ${arguments_.decision} for ${arguments_.youtubeVideoId}; ${result.records.length} total review(s).\n`);
    process.stdout.write("The decision is bound to the exact MIDI, receipts, and rendered WAV hashes.\n");
    return;
  }
  const result = arguments_.command === "build"
    ? await buildProductionDraftBundle(bundleOptions(arguments_))
    : { ...(await planProductionDraftBundle(bundleOptions(arguments_))), status: "audit" as const };
  const readiness = result.report;
  await writeProductionReadinessReport(readiness, path.resolve(arguments_.readinessPath));
  process.stdout.write(
    `Readiness: ${readiness.summary.validRecreations} verified recreation(s), `
      + `${readiness.summary.audioApproved} audio-approved, `
      + `${readiness.summary.draftBundleEligible} draft-bundle eligible, `
      + `${readiness.summary.publicPublicationReady} publication-ready.\n`,
  );
  process.stdout.write(`Report: ${path.resolve(arguments_.readinessPath)}\n`);
  if (arguments_.command === "build") {
    const built = result as Awaited<ReturnType<typeof buildProductionDraftBundle>>;
    if (built.status === "blocked") {
      process.stdout.write("No bundle was created because no item satisfies the current catalogue, audio-review, and toolchain-acknowledgement gates.\n");
    } else {
      process.stdout.write(`${built.status === "created" ? "Created" : "Verified existing"} bundle: ${built.destination}\n`);
      process.stdout.write("The bundle is DRAFT_IMPORT_ONLY; all media remains quarantined after import.\n");
    }
  }
  process.stdout.write("No database connection, YouTube request, Blob upload, publication, schedule, or pack mutation was performed.\n");
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  preparePrivateLibraryProductionBundleFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
