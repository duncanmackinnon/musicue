import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertSafeE2EDatabaseUrl,
  assertSafeE2EMediaRoot,
  configureE2EEnvironment,
  E2E_DATABASE_URL,
  E2E_MEDIA_ROOT,
  PROJECT_ROOT,
} from "./e2e-environment";
import { generateDemoAudio } from "./generate-demo-audio";

function runNodeScript(scriptPath: string, arguments_: string[] = []) {
  const result = spawnSync(process.execPath, [scriptPath, ...arguments_], {
    cwd: PROJECT_ROOT,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.relative(PROJECT_ROOT, scriptPath)} failed with exit code ${result.status ?? "unknown"}.`);
  }
}

export async function prepareE2E() {
  configureE2EEnvironment();
  const databasePath = assertSafeE2EDatabaseUrl(process.env.DATABASE_URL ?? E2E_DATABASE_URL);
  const mediaPath = assertSafeE2EMediaRoot(process.env.MEDIA_ROOT ?? E2E_MEDIA_ROOT);

  await Promise.all([
    rm(databasePath, { force: true }),
    rm(`${databasePath}-journal`, { force: true }),
    rm(`${databasePath}-shm`, { force: true }),
    rm(`${databasePath}-wal`, { force: true }),
    rm(mediaPath, { force: true, recursive: true }),
  ]);
  await Promise.all([
    mkdir(path.dirname(databasePath), { recursive: true }),
    mkdir(mediaPath, { recursive: true }),
  ]);
  // Prisma's Windows schema engine does not create a database file in a
  // nested directory reliably, even when the directory already exists.
  await writeFile(databasePath, "", { flag: "wx" });

  await generateDemoAudio(path.join(mediaPath, "demo"));
  const tsxCli = path.join(PROJECT_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  runNodeScript(tsxCli, [path.join(PROJECT_ROOT, "scripts", "generate-prisma-schemas.ts")]);
  runNodeScript(path.join(PROJECT_ROOT, "node_modules", "prisma", "build", "index.js"), [
    "db",
    "push",
    "--schema",
    path.join(PROJECT_ROOT, "prisma", "sqlite", "schema.prisma"),
  ]);
  runNodeScript(tsxCli, [path.join(PROJECT_ROOT, "scripts", "seed-demo.ts")]);
  console.log(`Prepared isolated Playwright state at ${E2E_DATABASE_URL} and ${E2E_MEDIA_ROOT}.`);
}

await prepareE2E();
