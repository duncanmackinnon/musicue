export type DatabaseKind = "sqlite" | "postgresql";
export type MediaStorageKind = "filesystem" | "blob";

type ProviderEnvironment = Record<string, string | undefined>;

export type ProviderConfiguration = {
  databaseKind: DatabaseKind;
  mediaStorageKind: MediaStorageKind;
};

function providerValue<T extends string>(
  name: "DATABASE_KIND" | "MEDIA_STORAGE",
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
  strict: boolean,
): T {
  if (value === undefined) {
    if (strict) {
      throw new Error(`${name} must be explicitly configured in production or Vercel`);
    }
    return fallback;
  }
  if (!allowed.includes(value as T)) {
    throw new Error(`Unsupported ${name}: ${value}`);
  }
  return value as T;
}

/**
 * Provider selection is permissive only for an undeployed local process. A
 * production or Vercel runtime must declare both providers, and Vercel may
 * never fall back to its ephemeral filesystem or a per-instance SQLite file.
 */
export function providerConfiguration(
  environment: ProviderEnvironment = process.env,
): ProviderConfiguration {
  const isVercel = environment.VERCEL !== undefined;
  const strict = environment.NODE_ENV === "production" || isVercel;
  const configuredDatabaseKind = providerValue(
    "DATABASE_KIND",
    environment.DATABASE_KIND,
    ["sqlite", "postgresql"] as const,
    "sqlite",
    strict,
  );
  const configuredMediaStorageKind = providerValue(
    "MEDIA_STORAGE",
    environment.MEDIA_STORAGE,
    ["filesystem", "blob"] as const,
    "filesystem",
    strict,
  );

  if (isVercel && (configuredDatabaseKind !== "postgresql" || configuredMediaStorageKind !== "blob")) {
    throw new Error("Vercel requires DATABASE_KIND=postgresql and MEDIA_STORAGE=blob");
  }

  return {
    databaseKind: configuredDatabaseKind,
    mediaStorageKind: configuredMediaStorageKind,
  };
}

export function databaseKind(environment: ProviderEnvironment = process.env): DatabaseKind {
  return providerConfiguration(environment).databaseKind;
}

export function mediaStorageKind(environment: ProviderEnvironment = process.env): MediaStorageKind {
  return providerConfiguration(environment).mediaStorageKind;
}

export function sqliteDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL ?? "file:./prisma/dev.db";
  if (!configured.startsWith("file:./")) return configured;
  const relative = configured.slice("file:./".length).replaceAll("\\", "/");
  if (!relative || relative.split("/").includes("..")) throw new Error("Relative SQLite URL must stay inside the project");
  return `file:${process.cwd().replaceAll("\\", "/")}/${relative}`;
}

export function requiredSecret(name: "SESSION_SECRET" | "TOKEN_HASH_SECRET"): string {
  const fallback = process.env.NODE_ENV === "production" ? undefined : `musicue-local-${name.toLowerCase()}-change-me`;
  const value = process.env[name] ?? fallback;
  if (!value || (process.env.NODE_ENV === "production" && value.length < 32)) {
    throw new Error(`${name} must contain at least 32 characters in production`);
  }
  return value;
}
