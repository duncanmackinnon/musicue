import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

import { toFileImportSpecifier } from "./lib/module-specifier.mjs";

const argumentsList = process.argv.slice(2);

if (argumentsList.includes("--help") || argumentsList.includes("-h")) {
  process.stdout.write(`Usage: pnpm setup:local [options]

Creates or completes a safe local .env.local, installs dependencies, prepares
the SQLite schema, and validates the resulting profile.

Options:
  --skip-install          Skip pnpm install when dependencies are already ready
  --with-corpus           Verify and import the YouTube metadata corpus (key required)
  --with-private-library  Separate and seed supplied local recordings (key/tools required)
  --reset-admin-password  Replace the local admin hash and show a new password once
  --help                  Show this help
`);
  process.exit(0);
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor !== 24) {
  process.stderr.write(`MusiCue local setup requires Node.js 24; found ${process.versions.node}.\n`);
  process.exit(1);
}

function pnpmInvocation(args) {
  const pnpmCli = process.env.npm_execpath;
  if (pnpmCli) {
    return { command: process.execPath, args: [pnpmCli, ...args] };
  }
  return {
    command: process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    args,
  };
}

function run(command, args, environment = process.env) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: environment,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!argumentsList.includes("--skip-install")) {
  process.stdout.write("Installing the lockfile-pinned Node dependencies...\n");
  const install = pnpmInvocation(["install", "--frozen-lockfile"]);
  run(install.command, install.args);
}

const tsxImport = toFileImportSpecifier(path.resolve("node_modules", "tsx", "dist", "loader.mjs"));
const bootstrap = path.resolve("scripts", "bootstrap-local-runner.ts");
run(process.execPath, ["--import", tsxImport, bootstrap, ...argumentsList], {
  ...process.env,
  MUSICUE_PNPM_EXEC_PATH: process.env.npm_execpath ?? "",
});
