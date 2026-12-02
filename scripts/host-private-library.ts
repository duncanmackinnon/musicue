import path from "node:path";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

import {
  applyHostedPrivateLibrary,
  assertHostedPrivatePlanEnvironment,
  type HostedPrivateLibraryPlan,
} from "../src/lib/catalog/private-library-hosting";

export type HostedPrivateCliArguments = {
  help: boolean;
  mode: "plan" | "apply";
  environmentFile?: string;
  limit?: number;
  videoId?: string;
  audio?: "humming";
};

const HELP = `Usage: pnpm library:host -- [plan|apply] --env-file <path> [options]

Plan or resumably import catalogue-current reconstructed instruments and humming into the
hosted operator-only private library. Plan is the default and never connects to
PostgreSQL or Blob. Both modes refresh every selected video's current YouTube
title and view count before any possible remote write.

Options:
  --env-file <path>   Required complete, ignored environment profile
  --limit <count>     Import only the first count after deterministic ordering
  --video-id <id>     Restrict the run to one exact 11-character YouTube ID
  --audio humming    Reconstructed instruments and synthesized humming (default)
  --help              Show this help

Apply writes PRIVATE arrangements, selectable unpublished revisions,
nonquarantined private Blob media, INTERNAL_TESTING rights, the private-library
pack, and current/future daily schedule rows. It never clears the production-
draft source marker or makes the content publicly publishable.

Filtered applies are additive. Only an unfiltered, failure-free apply retires
managed revisions that are no longer in the eligible inventory.
`;

export function parseHostedPrivateCliArguments(
  values: readonly string[],
): HostedPrivateCliArguments {
  const parsed: HostedPrivateCliArguments = { help: false, mode: "plan" };
  let sawMode = false;
  for (let index = 0; index < values.length; index += 1) {
    const argument = values[index];
    if (argument === "--") continue;
    if (argument === "--audio") {
      if (parsed.audio || values[index + 1] !== "humming") throw new Error("Pass --audio humming at most once.");
      parsed.audio = "humming";
      index += 1;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (argument === "plan" || argument === "apply") {
      if (sawMode) throw new Error("Pass exactly one mode: plan or apply.");
      parsed.mode = argument;
      sawMode = true;
      continue;
    }
    if (argument === "--env-file") {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--env-file requires a path.");
      if (parsed.environmentFile) throw new Error("Pass exactly one --env-file.");
      parsed.environmentFile = value;
      index += 1;
      continue;
    }
    if (argument === "--limit") {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--limit requires a count.");
      if (parsed.limit !== undefined) throw new Error("Pass at most one --limit.");
      const limit = Number(value);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
        throw new Error("--limit must be an integer from 1 through 500.");
      }
      parsed.limit = limit;
      index += 1;
      continue;
    }
    if (argument === "--video-id") {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--video-id requires an ID.");
      if (parsed.videoId) throw new Error("Pass at most one --video-id.");
      if (!/^[A-Za-z0-9_-]{11}$/u.test(value)) {
        throw new Error("--video-id must be an exact 11-character YouTube ID.");
      }
      parsed.videoId = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown hosted private option: ${argument}`);
  }
  if (!parsed.help && !parsed.environmentFile) {
    throw new Error("Pass an explicit --env-file <path>.");
  }
  return parsed;
}

const HOSTED_ENVIRONMENT_NAMES = [
  "NODE_ENV",
  "DATABASE_KIND",
  "MEDIA_STORAGE",
  "PRIVATE_LIBRARY_MODE",
  "PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE",
  "PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE",
  "VERCEL",
  "VERCEL_ENV",
  "POSTGRES_URL",
  "DATABASE_URL",
  "BLOB_READ_WRITE_TOKEN",
  "VERCEL_OIDC_TOKEN",
  "BLOB_STORE_ID",
  "YOUTUBE_API_KEY",
  "PUZZLE_TIME_ZONE",
] as const;

export async function loadExplicitHostedPrivateEnvironment(
  filePath: string,
  environment: Record<string, string | undefined> = process.env,
): Promise<void> {
  const values = parseEnv(await readFile(path.resolve(filePath), "utf8"));
  const validYouTubeKey = (value: string | undefined): boolean =>
    /^AIza[A-Za-z0-9_-]{35}$/u.test(value ?? "");
  let localYouTubeApiKey = environment.YOUTUBE_API_KEY;
  // The package command ends Node option parsing before forwarded arguments.
  // Keep this fallback defensive for direct invocation, and read only this one
  // value from .env.local; no local provider value crosses the boundary.
  if (!validYouTubeKey(localYouTubeApiKey)) {
    try {
      const localValues = parseEnv(await readFile(path.resolve(".env.local"), "utf8"));
      localYouTubeApiKey = localValues.YOUTUBE_API_KEY;
    } catch {
      // The environment assertion below reports the single actionable error.
    }
  }
  // A hosting profile is complete. Never combine inherited local database,
  // provider, identity, or storage credentials with values from this file.
  // The already-configured local YouTube key is the sole fallback because the
  // pre-write identity refresh is deliberately performed from this machine.
  for (const name of HOSTED_ENVIRONMENT_NAMES) delete environment[name];
  for (const name of HOSTED_ENVIRONMENT_NAMES) {
    const value = values[name];
    if (value !== undefined) environment[name] = value;
  }
  const explicitYouTubeKeyIsUsable = validYouTubeKey(values.YOUTUBE_API_KEY);
  const localYouTubeKeyIsUsable = validYouTubeKey(localYouTubeApiKey);
  if (!explicitYouTubeKeyIsUsable && localYouTubeKeyIsUsable) {
    environment.YOUTUBE_API_KEY = localYouTubeApiKey;
  }
  // A pulled Vercel profile may contain platform OIDC alongside the temporary
  // static token. This CLI is token-only, so sanitize the competing method in
  // both plan and apply processes as soon as the allowlisted profile is loaded.
  if (environment.BLOB_READ_WRITE_TOKEN?.trim()) {
    delete environment.VERCEL_OIDC_TOKEN;
    delete environment.BLOB_STORE_ID;
  }
}

export function prepareHostedPrivateApplyEnvironment(
  environment: Record<string, string | undefined> = process.env,
): void {
  // These two values describe the deliberately selected CLI operation. Keep a
  // conflicting explicit value so the strict assertion still fails closed.
  environment.NODE_ENV ??= "production";
  environment.PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE ??= "true";
  // Vercel env pulls can include both platform OIDC and a deliberately-added
  // static token. This importer always passes the static token explicitly.
  if (environment.BLOB_READ_WRITE_TOKEN?.trim()) {
    delete environment.VERCEL_OIDC_TOKEN;
    delete environment.BLOB_STORE_ID;
  }
}

function printPlan(plan: HostedPrivateLibraryPlan): void {
  const megabytes = plan.totalAudioBytes / (1024 * 1024);
  process.stdout.write(
    `Hosted-private plan ${plan.planId}: ${plan.itemCount} song(s), `
      + `${plan.assetCount} WAV(s), ${megabytes.toFixed(1)} MiB; `
      + `${plan.authoritativeFullRun ? "authoritative full" : "additive partial"} scope.\n`,
  );
  for (const { candidate } of plan.items) {
    process.stdout.write(
      `  ${candidate.review.song.releaseYear} · `
        + `${candidate.youtube.viewCount.toLocaleString("en-US")} views · `
        + `${candidate.review.song.artist} — ${candidate.review.song.title} `
        + `[${candidate.youtubeVideoId}]\n`,
    );
  }
  process.stdout.write(
    "Enforced: operator-only PRIVATE content; public rights, synchronization, and toolchain publication holds remain active.\n",
  );
}

export async function hostPrivateLibraryFromCli(
  values: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const arguments_ = parseHostedPrivateCliArguments(values);
  if (arguments_.help) {
    process.stdout.write(HELP);
    return;
  }
  await loadExplicitHostedPrivateEnvironment(arguments_.environmentFile!);
  assertHostedPrivatePlanEnvironment(process.env);
  const { fetchYouTubeVideoStatistics } = await import("../src/lib/server/youtube");
  const { planHostedHumming } = await import("../src/lib/catalog/private-library-humming");
  const plan = await planHostedHumming({
    videoId: arguments_.videoId,
    limit: arguments_.limit,
    fetchYouTubeStatistics: (videoId) => fetchYouTubeVideoStatistics(videoId, {
      apiKey: process.env.YOUTUBE_API_KEY,
    }),
  });
  printPlan(plan);
  if (arguments_.mode === "plan") {
    process.stdout.write(
      "Plan only: YouTube was read, but no PostgreSQL or Blob client was created. Re-run with apply after checking this list.\n",
    );
    return;
  }
  prepareHostedPrivateApplyEnvironment(process.env);
  const result = await applyHostedPrivateLibrary({
    plan,
    environment: process.env,
    createRuntime: async () => {
      const { createHostedPrivateRuntime } = await import(
        "../src/lib/server/private-library-hosting"
      );
      return createHostedPrivateRuntime(process.env);
    },
  });
  process.stdout.write(
    `Apply result: ${result.uploadedAssets} WAV(s) uploaded, `
      + `${result.resumedAssets} already verified; ${result.createdItems} song(s) created, `
      + `${result.resumedItems} resumed; ${result.playableRevisions} playable revision(s), `
      + `${result.retiredRevisions} retired, `
      + `${result.scheduledChanges} schedule change(s).\n`,
  );
  for (const failure of result.failures) {
    process.stderr.write(`${failure.youtubeVideoId}: ${failure.message}\n`);
  }
  if (result.failures.length > 0) {
    throw new Error(
      `${result.failures.length} song(s) failed. Re-run the identical command to resume verified uploads and successful database rows.`,
    );
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

if (invokedPath === import.meta.url) {
  hostPrivateLibraryFromCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  });
}
