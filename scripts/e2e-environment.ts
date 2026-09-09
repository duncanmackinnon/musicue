import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(scriptsDirectory, "..");
export const E2E_PORT = 3_100;
export const E2E_DATABASE_URL = "file:./var/test/musicue-e2e.db";
export const E2E_MEDIA_ROOT = "var/test/media-e2e";

const intendedTestDirectory = path.resolve(PROJECT_ROOT, "var", "test");
const intendedDatabasePath = path.resolve(intendedTestDirectory, "musicue-e2e.db");
const intendedMediaPath = path.resolve(intendedTestDirectory, "media-e2e");
const developmentDatabasePath = path.resolve(PROJECT_ROOT, "prisma", "dev.db");
const developmentMediaPath = path.resolve(PROJECT_ROOT, "var", "media");

function assertProjectRoot() {
  if (path.resolve(process.cwd()) !== PROJECT_ROOT) {
    throw new Error(
      `Playwright must run from the repository root (${PROJECT_ROOT}); refusing to resolve test storage from ${process.cwd()}.`,
    );
  }
}

function isInside(parent: string, candidate: string) {
  const relative = path.relative(parent, candidate);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function assertSafeE2EDatabaseUrl(databaseUrl: string): string {
  assertProjectRoot();
  if (databaseUrl !== E2E_DATABASE_URL) {
    throw new Error(
      `Refusing Playwright DATABASE_URL ${JSON.stringify(databaseUrl)}. E2E runs may use only ${E2E_DATABASE_URL}; prisma/dev.db and every path outside var/test are forbidden.`,
    );
  }
  if (
    intendedDatabasePath === developmentDatabasePath
    || !isInside(intendedTestDirectory, intendedDatabasePath)
  ) {
    throw new Error("The resolved Playwright database path failed its var/test safety boundary.");
  }
  return intendedDatabasePath;
}

export function assertSafeE2EMediaRoot(mediaRoot: string): string {
  assertProjectRoot();
  if (mediaRoot !== E2E_MEDIA_ROOT) {
    throw new Error(
      `Refusing Playwright MEDIA_ROOT ${JSON.stringify(mediaRoot)}. E2E runs may use only ${E2E_MEDIA_ROOT}; var/media and every path outside var/test are forbidden.`,
    );
  }
  if (intendedMediaPath === developmentMediaPath || !isInside(intendedTestDirectory, intendedMediaPath)) {
    throw new Error("The resolved Playwright media path failed its var/test safety boundary.");
  }
  return intendedMediaPath;
}

export function resolveE2EMediaFile(storageKey: string): string {
  const root = assertSafeE2EMediaRoot(process.env.MEDIA_ROOT ?? E2E_MEDIA_ROOT);
  const parts = storageKey.replaceAll("\\", "/").split("/");
  if (!parts.length || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid E2E media storage key: ${storageKey}`);
  }
  const candidate = path.resolve(root, ...parts);
  if (!isInside(root, candidate)) {
    throw new Error(`E2E media path escaped its isolated root: ${storageKey}`);
  }
  return candidate;
}

export function configureE2EEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.DATABASE_URL) assertSafeE2EDatabaseUrl(environment.DATABASE_URL);
  if (environment.MEDIA_ROOT) assertSafeE2EMediaRoot(environment.MEDIA_ROOT);
  if (environment.DATABASE_KIND && environment.DATABASE_KIND !== "sqlite") {
    throw new Error("Playwright refuses a non-SQLite DATABASE_KIND.");
  }
  if (environment.MEDIA_STORAGE && environment.MEDIA_STORAGE !== "filesystem") {
    throw new Error("Playwright refuses a non-filesystem MEDIA_STORAGE provider.");
  }

  Object.assign(environment, {
    MUSICUE_E2E: "true",
    DATABASE_KIND: "sqlite",
    DATABASE_URL: E2E_DATABASE_URL,
    MEDIA_STORAGE: "filesystem",
    MEDIA_ROOT: E2E_MEDIA_ROOT,
    ALLOW_DEMO_CATALOGUE: "true",
    NEXT_PUBLIC_APP_URL: `http://localhost:${E2E_PORT}`,
  });

  return environment;
}
