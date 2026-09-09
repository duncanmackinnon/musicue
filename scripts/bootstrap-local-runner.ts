import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const ENV_PATH = path.join(PROJECT_ROOT, ".env.local");
const ENV_TEMPLATE_PATH = path.join(PROJECT_ROOT, ".env.example");

const MANAGED_DEFAULTS = {
  DATABASE_KIND: "sqlite",
  DATABASE_URL: "file:./prisma/dev.db",
  PUZZLE_TIME_ZONE: "UTC",
  MEDIA_STORAGE: "filesystem",
  MEDIA_ROOT: "var/media",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  ALLOW_DEMO_CATALOGUE: "false",
  PRIVATE_LIBRARY_MODE: "false",
  PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS: "false",
  PRIVATE_LIBRARY_SOURCE_ROOT: "var/source-audio/private",
  MUSICUE_DEMUCS_MODEL: "htdemucs_ft",
  MUSICUE_DEMUCS_DEVICE: "auto",
} as const;

const PLACEHOLDER_PATTERN = /replace|example|change[-_ ]?me|placeholder|at-least|random|different.*secret/iu;
const SUPPORTED_SOURCE_EXTENSIONS = new Set([".wav", ".flac", ".mp3", ".m4a", ".ogg"]);

export type LocalEnvironmentPlan = {
  source: string;
  values: Record<string, string>;
  changed: boolean;
  generatedAdminPassword?: string;
  warnings: string[];
};

function quoteDotEnv(value: string): string {
  return JSON.stringify(value);
}

function assignmentCount(source: string, name: string): number {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return [...source.matchAll(new RegExp(`^\\s*${escapedName}\\s*=`, "gmu"))].length;
}

function setDotEnvValue(source: string, name: string, value: string): string {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const assignment = new RegExp(`^(\\s*)${escapedName}\\s*=.*$`, "mu");
  const line = `${name}=${quoteDotEnv(value)}`;
  if (assignment.test(source)) return source.replace(assignment, line);
  const separator = source.length === 0 || source.endsWith("\n") ? "" : "\n";
  return `${source}${separator}${line}\n`;
}

function validateManagedDuplicates(source: string): void {
  for (const name of [
    ...Object.keys(MANAGED_DEFAULTS),
    "SESSION_SECRET",
    "TOKEN_HASH_SECRET",
    "ADMIN_PASSWORD_HASH",
  ]) {
    if (assignmentCount(source, name) > 1) {
      throw new Error(`.env.local defines ${name} more than once; remove the duplicate before running setup.`);
    }
  }
}

function assertLocalDatabaseUrl(value: string): void {
  if (!value.startsWith("file:./")) {
    throw new Error("Local setup refuses a non-project-relative DATABASE_URL.");
  }
  const relative = value.slice("file:./".length).replaceAll("\\", "/");
  if (!relative || relative.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Local DATABASE_URL must stay inside the repository and may not contain empty or parent segments.");
  }
}

function assertLocalMediaRoot(value: string): void {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized
    || path.isAbsolute(normalized)
    || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Local MEDIA_ROOT must be a project-relative path without empty or parent segments.");
  }
}

function assertLoopbackAppUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Local NEXT_PUBLIC_APP_URL must be an absolute loopback URL.");
  }
  const hostname = url.hostname.toLocaleLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  const octets = hostname.split(".");
  const loopback = hostname === "localhost"
    || hostname === "::1"
    || (octets.length === 4
      && octets[0] === "127"
      && octets.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255));
  if (!loopback || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new Error("Local NEXT_PUBLIC_APP_URL must use HTTP(S) on localhost or a loopback IP.");
  }
}

function isValidAdminHash(value: string): boolean {
  const parts = /^scrypt:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/u.exec(value);
  if (!parts) return false;
  try {
    const salt = Buffer.from(parts[1], "base64url");
    const digest = Buffer.from(parts[2], "base64url");
    return salt.toString("base64url") === parts[1]
      && digest.toString("base64url") === parts[2]
      && salt.byteLength === 16
      && digest.byteLength === 64;
  } catch {
    return false;
  }
}

function createAdminCredential(): { password: string; hash: string } {
  const password = randomBytes(18).toString("base64url");
  const salt = randomBytes(16);
  const digest = scryptSync(password, salt, 64);
  return {
    password,
    hash: `scrypt:${salt.toString("base64url")}:${digest.toString("base64url")}`,
  };
}

export function planLocalEnvironment(
  existingSource: string | null,
  templateSource: string,
  options: { privateLibraryMode?: boolean; resetAdminPassword?: boolean } = {},
): LocalEnvironmentPlan {
  let source = existingSource ?? templateSource;
  validateManagedDuplicates(source);
  let values = parseEnv(source) as Record<string, string>;
  const warnings: string[] = [];
  let generatedAdminPassword: string | undefined;

  const setValue = (name: string, value: string): void => {
    source = setDotEnvValue(source, name, value);
    values = { ...values, [name]: value };
  };

  for (const [name, defaultValue] of Object.entries(MANAGED_DEFAULTS)) {
    const current = values[name];
    if (current === undefined || current === "") setValue(name, defaultValue);
  }

  if (options.privateLibraryMode !== undefined) {
    setValue("PRIVATE_LIBRARY_MODE", String(options.privateLibraryMode));
  }

  if (values.DATABASE_KIND !== "sqlite") {
    throw new Error("Local setup refuses to overwrite DATABASE_KIND; use a SQLite .env.local or move the deployment profile aside.");
  }
  assertLocalDatabaseUrl(values.DATABASE_URL);
  if (values.MEDIA_STORAGE !== "filesystem") {
    throw new Error("Local setup refuses to overwrite MEDIA_STORAGE; local bootstrap requires filesystem storage.");
  }
  assertLocalMediaRoot(values.MEDIA_ROOT);
  assertLoopbackAppUrl(values.NEXT_PUBLIC_APP_URL);
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: values.PUZZLE_TIME_ZONE }).format(new Date());
  } catch {
    throw new Error("PUZZLE_TIME_ZONE must be a valid IANA timezone before local setup can continue.");
  }

  for (const secretName of ["SESSION_SECRET", "TOKEN_HASH_SECRET"] as const) {
    const current = values[secretName];
    if (!current || PLACEHOLDER_PATTERN.test(current)) {
      setValue(secretName, randomBytes(32).toString("base64url"));
    } else if (current.length < 32) {
      throw new Error(`${secretName} is user-supplied but shorter than 32 characters; replace it explicitly.`);
    }
  }
  if (values.SESSION_SECRET === values.TOKEN_HASH_SECRET) {
    throw new Error("SESSION_SECRET and TOKEN_HASH_SECRET must be independent values.");
  }

  const adminHash = values.ADMIN_PASSWORD_HASH;
  if (!adminHash || options.resetAdminPassword) {
    const credential = createAdminCredential();
    setValue("ADMIN_PASSWORD_HASH", credential.hash);
    generatedAdminPassword = credential.password;
  } else if (!isValidAdminHash(adminHash)) {
    throw new Error("ADMIN_PASSWORD_HASH is nonempty but invalid; replace it explicitly instead of allowing setup to overwrite it.");
  }

  if (values.POSTGRES_URL?.trim()) {
    warnings.push("POSTGRES_URL is present but ignored by SQLite; keep deployment credentials out of the local profile.");
  }
  if (values.ALLOW_DEMO_CATALOGUE === "true") {
    warnings.push("ALLOW_DEMO_CATALOGUE=true is retained, but bootstrap will not seed procedural fixtures.");
  }

  return {
    source,
    values,
    changed: existingSource === null || source !== existingSource,
    generatedAdminPassword,
    warnings,
  };
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function atomicWrite(filePath: string, source: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, source, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    await rename(temporary, filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "EPERM") throw error;
    await writeFile(filePath, source, { encoding: "utf8", mode: 0o600 });
    await rm(temporary, { force: true });
  }
}

function runPnpm(script: string, argumentsList: readonly string[], environment: NodeJS.ProcessEnv): void {
  const pnpmCli = process.env.MUSICUE_PNPM_EXEC_PATH || process.env.npm_execpath;
  const command = pnpmCli
    ? { executable: process.execPath, args: [pnpmCli, "run", script, ...argumentsList] }
    : { executable: process.platform === "win32" ? "pnpm.cmd" : "pnpm", args: ["run", script, ...argumentsList] };
  const result = spawnSync(command.executable, command.args, {
    cwd: PROJECT_ROOT,
    env: environment,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${script} failed with exit code ${result.status ?? "unknown"}.`);
}

async function containsPrivateSource(root: string): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isFile() && SUPPORTED_SOURCE_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase())) return true;
  }
  return false;
}

async function hasCurrentSeparatedManifest(mediaRoot: string): Promise<boolean> {
  try {
    const raw = JSON.parse(
      await readFile(path.join(mediaRoot, "private", "manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    const provenance = raw.provenance as Record<string, unknown> | undefined;
    return raw.generator === "musicue-private-source-separation"
      && raw.generatorVersion === 2
      && provenance?.sourceAudioUsed === true
      && provenance.separatedSourceAudio === true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) {
      throw error;
    }
  }

  const checkpointRoot = path.join(mediaRoot, "private", "checkpoints");
  const containsCheckpoint = async (directory: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory() && await containsCheckpoint(entryPath)) return true;
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".json") continue;
      try {
        const checkpoint = JSON.parse(await readFile(entryPath, "utf8")) as Record<string, unknown>;
        const arrangement = checkpoint.arrangement as Record<string, unknown> | undefined;
        if (
          checkpoint.schemaVersion === 1
          && typeof checkpoint.youtubeVideoId === "string"
          && Array.isArray(arrangement?.stems)
          && arrangement.stems.length >= 2
        ) return true;
      } catch {
        // Ignore incomplete or malformed checkpoint files; the seeder verifies them fully.
      }
    }
    return false;
  };
  return containsCheckpoint(checkpointRoot);
}

function assertNoConflictingShellProvider(plan: LocalEnvironmentPlan): void {
  for (const name of ["DATABASE_KIND", "DATABASE_URL", "MEDIA_STORAGE", "MEDIA_ROOT"] as const) {
    const shellValue = process.env[name];
    if (shellValue !== undefined && shellValue !== plan.values[name]) {
      throw new Error(
        `The shell exports ${name} with a value that conflicts with .env.local. Remove that shell variable before local setup.`,
      );
    }
  }
}

export async function bootstrapLocal(argumentsList: readonly string[] = process.argv.slice(2)): Promise<void> {
  const allowed = new Set([
    "--skip-install",
    "--with-corpus",
    "--with-private-library",
    "--reset-admin-password",
  ]);
  const unknown = argumentsList.find((argument) => !allowed.has(argument));
  if (unknown) throw new Error(`Unknown local setup option: ${unknown}`);
  const withCorpus = argumentsList.includes("--with-corpus");
  const withPrivateLibrary = argumentsList.includes("--with-private-library");
  const resetAdminPassword = argumentsList.includes("--reset-admin-password");

  const [existingSource, templateSource] = await Promise.all([
    readOptional(ENV_PATH),
    readFile(ENV_TEMPLATE_PATH, "utf8"),
  ]);
  let plan = planLocalEnvironment(existingSource, templateSource, {
    privateLibraryMode: withPrivateLibrary ? false : undefined,
    resetAdminPassword,
  });
  assertNoConflictingShellProvider(plan);

  if ((withCorpus || withPrivateLibrary) && !plan.values.YOUTUBE_API_KEY?.trim()) {
    throw new Error(
      `${withPrivateLibrary ? "Private-library seeding" : "YouTube corpus import"} requires YOUTUBE_API_KEY. `
        + "Create the external Google credential first, add it to .env.local, and rerun setup.",
    );
  }

  const sourceRoot = path.resolve(PROJECT_ROOT, plan.values.PRIVATE_LIBRARY_SOURCE_ROOT);
  const mediaRoot = path.resolve(PROJECT_ROOT, plan.values.MEDIA_ROOT);
  if (withPrivateLibrary && !(await containsPrivateSource(sourceRoot))) {
    throw new Error(
      `No supported source recordings were found under ${path.relative(PROJECT_ROOT, sourceRoot)}. `
        + "Add the operator-supplied files before requesting --with-private-library.",
    );
  }

  if (!withPrivateLibrary
      && plan.values.PRIVATE_LIBRARY_MODE === "true"
      && !(await hasCurrentSeparatedManifest(mediaRoot))) {
    plan = {
      ...planLocalEnvironment(plan.source, templateSource, { privateLibraryMode: false }),
      generatedAdminPassword: plan.generatedAdminPassword,
      warnings: [
        ...plan.warnings,
        "PRIVATE_LIBRARY_MODE was disabled because no current source-separated v2 manifest exists; legacy MIDI-synth assets are never treated as playable content.",
      ],
    };
  }

  if (plan.changed) {
    await atomicWrite(ENV_PATH, plan.source);
    process.stdout.write(`${existingSource === null ? "Created" : "Updated"} .env.local without replacing user credentials.\n`);
  } else {
    process.stdout.write(".env.local is already complete; preserving it unchanged.\n");
  }
  for (const warning of plan.warnings) process.stdout.write(`WARN: ${warning}\n`);
  if (plan.generatedAdminPassword) {
    process.stdout.write(
      "\nGenerated a local administrator password. It is shown once; save it in your password manager now:\n"
        + `  ${plan.generatedAdminPassword}\n\n`,
    );
  }

  await Promise.all([
    mkdir(path.resolve(PROJECT_ROOT, plan.values.MEDIA_ROOT), { recursive: true }),
    mkdir(sourceRoot, { recursive: true }),
    mkdir(path.join(PROJECT_ROOT, "var", "corpus", "youtube"), { recursive: true }),
  ]);

  const childEnvironment: NodeJS.ProcessEnv = { ...process.env, ...plan.values };
  delete childEnvironment.POSTGRES_URL;
  runPnpm("db:generate", [], childEnvironment);
  runPnpm("db:push", [], childEnvironment);
  runPnpm("env:check", ["--", "--target", "local"], childEnvironment);

  if (withCorpus) {
    runPnpm("youtube:verify", [], childEnvironment);
    runPnpm("corpus:refresh", [], childEnvironment);
  }
  if (withPrivateLibrary) {
    const privateEnvironment: NodeJS.ProcessEnv = {
      ...childEnvironment,
      PRIVATE_LIBRARY_MODE: "true",
    };
    runPnpm("youtube:verify", [], privateEnvironment);
    runPnpm("audio:tools:setup", [], privateEnvironment);
    runPnpm("library:inventory", [], privateEnvironment);
    runPnpm("library:hydrate", [], privateEnvironment);
    runPnpm("library:suggest", [], privateEnvironment);
    runPnpm("library:release-evidence", [], privateEnvironment);
    runPnpm("library:approve-exact", [], privateEnvironment);
    runPnpm("library:separate", [], privateEnvironment);
    runPnpm("library:seed", ["--require-at-least-one"], privateEnvironment);

    const enabledPlan = planLocalEnvironment(plan.source, templateSource, {
      privateLibraryMode: true,
    });
    await atomicWrite(ENV_PATH, enabledPlan.source);
    plan = {
      ...enabledPlan,
      generatedAdminPassword: plan.generatedAdminPassword,
      warnings: plan.warnings,
    };
    childEnvironment.PRIVATE_LIBRARY_MODE = "true";
    runPnpm("env:check", ["--", "--target", "local"], childEnvironment);
    process.stdout.write("Enabled PRIVATE_LIBRARY_MODE after source separation and database seeding succeeded.\n");
  }

  await stat(path.join(PROJECT_ROOT, "prisma", "dev.db"));
  process.stdout.write(
    "\nLocal bootstrap is complete. Start MusiCue with `pnpm dev` and open http://localhost:3000.\n",
  );
  if (!withCorpus && !plan.values.YOUTUBE_API_KEY?.trim()) {
    process.stdout.write("External action remaining: create a YouTube Data API v3 key before metadata import or view refresh.\n");
  }
  if (!withPrivateLibrary) {
    process.stdout.write(
      "Playable private arrangements require local recordings named with terminal [YouTubeVideoId] values; after adding them and a valid YOUTUBE_API_KEY, run `pnpm setup:content`.\n",
    );
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  bootstrapLocal().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
