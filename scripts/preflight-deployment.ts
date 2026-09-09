import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

type DeploymentTarget = "preview" | "production";

const argumentList = process.argv.slice(2).filter((argument) => argument !== "--");
const targetIndex = argumentList.indexOf("--target");
const target = targetIndex >= 0 ? argumentList[targetIndex + 1] : undefined;

if (target !== "preview" && target !== "production") {
  process.stderr.write(
    "Usage: pnpm deploy:preflight -- --target <preview|production>\n",
  );
  process.exitCode = 1;
} else {
  await preflight(target);
}

function runPnpm(argumentsList: string[]): number {
  const pnpmEntryPoint = process.env.npm_execpath;
  const result = pnpmEntryPoint
    ? spawnSync(process.execPath, [pnpmEntryPoint, ...argumentsList], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
    })
    : spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", argumentsList, {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
    });
  return result.status ?? 1;
}

function runGit(argumentsList: string[]): { ok: boolean; output: string } {
  const result = spawnSync("git", argumentsList, {
    cwd: process.cwd(),
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    ok: result.status === 0,
    output: result.stdout.trim(),
  };
}

async function findExternalReleaseBlockers(): Promise<string[]> {
  const blockers: string[] = [];
  const insideRepository = runGit(["rev-parse", "--is-inside-work-tree"]);
  if (!insideRepository.ok || insideRepository.output !== "true") {
    return ["This directory is not a Git worktree."];
  }

  if (!runGit(["rev-parse", "--verify", "HEAD"]).ok) {
    blockers.push("The repository has no commit; review the tree and create the initial commit.");
  }
  if (!runGit(["remote", "get-url", "origin"]).ok) {
    blockers.push("No origin remote is configured; create/select the repository and add its origin URL.");
  }
  if (runGit(["status", "--porcelain"]).output) {
    blockers.push("The working tree has uncommitted changes; a Git-backed deployment would not contain this exact tree.");
  }

  const projectFile = path.join(process.cwd(), ".vercel", "project.json");
  let projectLink: { orgId?: unknown; projectId?: unknown } | undefined;
  try {
    projectLink = JSON.parse(await readFile(projectFile, "utf8")) as {
      orgId?: unknown;
      projectId?: unknown;
    };
  } catch {
    // Missing and malformed links are reported identically without invoking Vercel.
  }
  if (typeof projectLink?.orgId !== "string" || typeof projectLink.projectId !== "string") {
    blockers.push("The worktree is not linked to a Vercel project; import it in the dashboard or run `vercel link` later.");
  }

  return blockers;
}

async function preflight(target: DeploymentTarget): Promise<void> {
  process.stdout.write(`\nLocal repository readiness (${target})\n`);
  const repositoryStatus = runPnpm(["deploy:check"]);

  process.stdout.write(`\nLoaded environment readiness (${target})\n`);
  const environmentStatus = runPnpm(["env:check", "--", "--target", target]);

  const blockers = await findExternalReleaseBlockers();
  process.stdout.write("\nExternal release state (read-only)\n");
  if (blockers.length === 0) {
    process.stdout.write("  OK    Git history, origin, clean tree, and local Vercel link are present\n");
  } else {
    for (const blocker of blockers) process.stdout.write(`  BLOCK ${blocker}\n`);
  }

  const localReady = repositoryStatus === 0 && environmentStatus === 0;
  process.stdout.write(`\nLocal readiness: ${localReady ? "PASS" : "FAIL"}\n`);
  process.stdout.write(`External release blockers: ${blockers.length}\n`);
  process.stdout.write("No network request, migration, upload, project link, commit, or deployment was performed.\n");
  if (!localReady || blockers.length > 0) process.exitCode = 1;
}
