import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  parsePendingReviewArguments,
  preparePendingReviewReport,
  recordPendingReviewDecision,
} from "../src/lib/catalog/private-library-pending-review";

const HELP = `Usage: pnpm library:review:pending -- [report] [path options]
       pnpm library:review:catalog -- approve <fingerprint-bound options>
       pnpm library:review:catalog -- reject <fingerprint-bound options>

Build a deterministic, offline HTML queue for catalogue metadata that the exact
evidence importer could not resolve. The page contains recorded YouTube, Apple,
and MusicBrainz facts plus copyable manual-decision commands. Report mode never
changes reviewed metadata. Approve/reject writes exactly one explicit decision.

Path options:
  --inventory <path>         Default var/private-library/inventory.v1.json
  --youtube <path>           Default var/private-library/youtube.v1.json
  --suggestions <path>       Default var/private-library/identity-suggestions.v1.json
  --release-evidence <path>  Default var/private-library/release-evidence.v1.json
  --reviewed <path>          Default var/private-library/reviewed.v1.json
  --output-root <path>       Default var/private-library/reviews/pending

Decision options are generated verbatim in the report. Do not hand-edit their
video, item, or option fingerprints. This command never calls a network service,
runs inference, uploads media, publishes content, or touches a database.
`;

export async function reviewPendingPrivateLibraryFromCli(
  values: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parsePendingReviewArguments(values);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  if (arguments_.mode === "REPORT") {
    const result = await preparePendingReviewReport(arguments_);
    process.stdout.write(
      `${result.status === "created" ? "Created" : "Verified existing"} offline pending-review queue with ${result.model.items.length} unresolved item(s).\n`,
    );
    process.stdout.write(`Review page: ${path.resolve(result.pagePath)}\n`);
    process.stdout.write(`Evidence fingerprint: ${result.model.evidenceFingerprint}\n`);
    process.stdout.write("No approval, network request, inference, database row, upload, or publication was changed.\n");
    return;
  }
  const result = await recordPendingReviewDecision(arguments_);
  process.stdout.write(
    `${result.decision === "APPROVED" ? "Approved" : "Rejected"} ${result.videoId} from the exact copied command.\n`,
  );
  process.stdout.write(`Reviewed catalogue: ${path.resolve(result.reviewedPath)}\n`);
  process.stdout.write(
    result.decision === "REJECTED"
      ? "The prior fingerprint-bound approval command remains reversible while evidence is unchanged.\n"
      : "Re-run report mode to create the next fingerprint-bound queue.\n",
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  reviewPendingPrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
