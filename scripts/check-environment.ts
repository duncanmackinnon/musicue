import path from "node:path";

type Target = "local" | "preview" | "production" | "migration";

const argumentsList = process.argv.slice(2);
const targetIndex = argumentsList.indexOf("--target");
const rawTarget = targetIndex >= 0 ? argumentsList[targetIndex + 1] : "local";
const validTargets = new Set<Target>(["local", "preview", "production", "migration"]);

if (!rawTarget || !validTargets.has(rawTarget as Target)) {
  process.stderr.write(
    "Usage: pnpm env:check -- --target <local|preview|production|migration>\n",
  );
  process.exitCode = 1;
} else {
  checkEnvironment(rawTarget as Target);
}

function checkEnvironment(target: Target): void {
  const errors: string[] = [];
  const warnings: string[] = [];
  const passed: string[] = [];
  const environment = process.env;

  const fail = (message: string): void => { errors.push(message); };
  const warn = (message: string): void => { warnings.push(message); };
  const pass = (message: string): void => { passed.push(message); };
  const rawValue = (name: string): string | undefined => environment[name];
  const value = (name: string): string => rawValue(name)?.trim() ?? "";

  const requireExact = (name: string, expected: string): void => {
    const actual = rawValue(name);
    if (actual === expected) pass(`${name} is ${expected}`);
    else fail(`${name} must be exactly ${expected}; found ${actual ? "a different value" : "no value"}`);
  };

  const requireSecret = (name: string): string => {
    const secret = value(name);
    if (secret.length < 32) {
      fail(`${name} must contain at least 32 characters`);
    } else if (/replace|example|change[-_ ]?me|placeholder|at-least|random|different.*secret/iu.test(secret)) {
      fail(`${name} still looks like a template value`);
    } else {
      pass(`${name} is present and at least 32 characters`);
    }
    return secret;
  };

  const checkTimeZone = (): void => {
    const timeZone = rawValue("PUZZLE_TIME_ZONE") ?? "UTC";
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
      pass("PUZZLE_TIME_ZONE is a valid IANA timezone");
    } catch {
      fail("PUZZLE_TIME_ZONE must be a valid IANA timezone such as UTC or America/Toronto");
    }
  };

  const checkPostgres = (migration: boolean): void => {
    requireExact("DATABASE_KIND", "postgresql");
    const postgresUrl = rawValue("POSTGRES_URL");
    const databaseUrl = rawValue("DATABASE_URL");
    const selectedName = postgresUrl !== undefined ? "POSTGRES_URL" : "DATABASE_URL";
    const selectedUrl = postgresUrl ?? databaseUrl;

    if (!selectedUrl?.trim()) {
      fail("POSTGRES_URL or DATABASE_URL must provide a PostgreSQL connection string");
      return;
    }
    if (postgresUrl !== undefined && databaseUrl !== undefined && postgresUrl !== databaseUrl && !migration) {
      fail("POSTGRES_URL differs from DATABASE_URL and will silently override it");
    }

    try {
      const parsed = new URL(selectedUrl);
      if (!(["postgres:", "postgresql:"] as const).includes(parsed.protocol as "postgres:" | "postgresql:")) {
        fail(`${selectedName} must use the postgres:// or postgresql:// scheme`);
        return;
      }
      if (/ep-example|user:password|<|>|\.\.\.|\.example(?:[/:]|$)/iu.test(selectedUrl)) {
        fail(`${selectedName} still looks like a documented placeholder URL`);
      }
      pass(`${selectedName} is a PostgreSQL URL`);
      if (parsed.searchParams.get("sslmode") !== "require") {
        warn(`${selectedName} does not declare sslmode=require`);
      }
      const pooled = parsed.hostname.includes("-pooler");
      if (migration && pooled) fail("Migration POSTGRES_URL must be the direct Neon URL without -pooler");
      else if (!migration && !pooled) warn("Runtime database URL does not look like a Neon pooled host (-pooler)");
      else pass(migration ? "Migration URL looks direct" : "Runtime URL looks pooled");
    } catch {
      fail(`${selectedName} is not a valid URL`);
    }
  };

  if (target === "migration") {
    checkPostgres(true);
  } else if (target === "local") {
    requireExact("DATABASE_KIND", "sqlite");
    const databaseUrl = value("DATABASE_URL");
    if (databaseUrl.startsWith("file:")) pass("DATABASE_URL is a SQLite file URL");
    else fail("Local DATABASE_URL must be a file: SQLite URL");
    requireExact("MEDIA_STORAGE", "filesystem");

    const mediaRoot = rawValue("MEDIA_ROOT") ?? "var/media";
    const normalizedMediaRoot = mediaRoot.replaceAll("\\", "/").replace(/^\.\//u, "");
    if (!normalizedMediaRoot
      || path.isAbsolute(normalizedMediaRoot)
      || normalizedMediaRoot.split("/").includes("..")) {
      fail("MEDIA_ROOT must be a project-relative path without parent traversal");
    } else {
      pass("MEDIA_ROOT is project-relative");
    }

    const appUrl = value("NEXT_PUBLIC_APP_URL");
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname)) {
        fail("Local NEXT_PUBLIC_APP_URL must be an HTTP loopback URL");
      } else {
        pass("NEXT_PUBLIC_APP_URL is a local loopback URL");
      }
    } catch {
      fail("NEXT_PUBLIC_APP_URL must be a valid absolute URL");
    }

    checkTimeZone();
    requireSecret("SESSION_SECRET");
    requireSecret("TOKEN_HASH_SECRET");
    if (value("ADMIN_PASSWORD_HASH")) pass("ADMIN_PASSWORD_HASH is present");
    else warn("ADMIN_PASSWORD_HASH is empty; administrator login will always fail");
    for (const hostedMode of [
      "PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE",
      "PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE",
    ] as const) {
      if (!value(hostedMode) || value(hostedMode) === "false") {
        pass(`${hostedMode} is disabled locally`);
      } else {
        fail(`${hostedMode} must be false or unset in local development`);
      }
    }
    const localYoutubeKey = value("YOUTUBE_API_KEY");
    if (!localYoutubeKey) {
      warn("YOUTUBE_API_KEY is empty; YouTube verification and corpus pulls will fail");
    } else if (!/^AIza[A-Za-z0-9_-]{35}$/u.test(localYoutubeKey)) {
      warn("YOUTUBE_API_KEY does not look like a standard Google API key (normally AIza + 35 characters); do not use an OAuth client ID");
    } else {
      pass("YOUTUBE_API_KEY has the standard Google API-key shape");
    }
  } else {
    checkPostgres(false);
    requireExact("MEDIA_STORAGE", "blob");
    checkTimeZone();

    const blobStoreId = value("BLOB_STORE_ID");
    const blobWebhookPublicKey = value("BLOB_WEBHOOK_PUBLIC_KEY");
    const legacyBlobToken = value("BLOB_READ_WRITE_TOKEN");
    const realStoreId = Boolean(blobStoreId)
      && !/example|placeholder|paste|store-id|\.\.\./iu.test(blobStoreId);
    const realWebhookKey = Boolean(blobWebhookPublicKey)
      && !/example|placeholder|paste|public-key/iu.test(blobWebhookPublicKey);
    const realLegacyToken = Boolean(legacyBlobToken)
      && !/example|placeholder|connected-store-token|paste|test-token/iu.test(legacyBlobToken);
    if (realStoreId && realWebhookKey) {
      pass("Private Blob OIDC store ID and webhook public key are present");
      if (!value("VERCEL_OIDC_TOKEN")) {
        warn("VERCEL_OIDC_TOKEN is not visible here; Vercel must inject it at Function runtime");
      } else {
        pass("VERCEL_OIDC_TOKEN is available to this process");
      }
    } else if (realLegacyToken && realWebhookKey) {
      pass("Legacy private Blob token and webhook public key are present");
      warn("BLOB_READ_WRITE_TOKEN is the legacy fallback; prefer a connected OIDC store");
    } else {
      fail(
        "Private Blob needs BLOB_STORE_ID + BLOB_WEBHOOK_PUBLIC_KEY for OIDC, "
          + "or legacy BLOB_READ_WRITE_TOKEN + BLOB_WEBHOOK_PUBLIC_KEY",
      );
    }

    const sessionSecret = requireSecret("SESSION_SECRET");
    const tokenHashSecret = requireSecret("TOKEN_HASH_SECRET");
    if (sessionSecret && sessionSecret === tokenHashSecret) {
      fail("SESSION_SECRET and TOKEN_HASH_SECRET must be different values");
    } else if (sessionSecret && tokenHashSecret) {
      pass("SESSION_SECRET and TOKEN_HASH_SECRET are independent");
    }

    const adminHash = value("ADMIN_PASSWORD_HASH");
    const adminParts = /^scrypt:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/u.exec(adminHash);
    if (adminParts
      && Buffer.from(adminParts[1], "base64url").byteLength === 16
      && Buffer.from(adminParts[2], "base64url").byteLength === 64) {
      pass("ADMIN_PASSWORD_HASH has the expected scrypt format");
    } else {
      fail("ADMIN_PASSWORD_HASH must be the complete output of pnpm admin:hash");
    }

    const youtubeKey = value("YOUTUBE_API_KEY");
    if (
      !youtubeKey
      || /replace|example|placeholder|production-standard-api-key|paste|test-key/iu.test(youtubeKey)
      || !/^AIza[A-Za-z0-9_-]{35}$/u.test(youtubeKey)
    ) {
      fail("YOUTUBE_API_KEY must contain the environment's server-only standard API key");
    } else {
      pass("YOUTUBE_API_KEY is present");
    }

    const appUrl = value("NEXT_PUBLIC_APP_URL");
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol !== "https:" || parsed.origin !== parsed.href.replace(/\/$/u, "")) {
        fail("NEXT_PUBLIC_APP_URL must be an origin-only HTTPS URL without a path");
      } else {
        pass("NEXT_PUBLIC_APP_URL is an HTTPS origin");
      }
    } catch {
      fail("NEXT_PUBLIC_APP_URL must be a valid absolute HTTPS URL");
    }

    for (const flag of [
      "ALLOW_DEMO_CATALOGUE",
      "PRIVATE_LIBRARY_MODE",
      "PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS",
    ] as const) {
      if (!value(flag) || value(flag) === "false") pass(`${flag} is disabled`);
      else fail(`${flag} must be false or unset outside local development`);
    }

    const hostedOperatorMode = value("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE");
    if (!hostedOperatorMode || hostedOperatorMode === "false") {
      pass("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE is disabled");
    } else if (hostedOperatorMode !== "true") {
      fail("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE must be exactly true, false, or unset");
    } else if (target !== "production") {
      fail("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE may be enabled only for Production");
    } else {
      pass("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE enables admin-cookie-scoped Production playback");
    }

    const hostedPublicMode = value("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE");
    if (!hostedPublicMode || hostedPublicMode === "false") {
      pass("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE is disabled");
    } else if (hostedPublicMode !== "true") {
      fail("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE must be exactly true, false, or unset");
    } else if (target !== "production") {
      fail("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE may be enabled only for Production");
    } else {
      pass("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE enables anonymous Production playback");
    }

    for (const localOnly of [
      "MEDIA_ROOT",
      "PRIVATE_LIBRARY_SOURCE_ROOT",
      "MUSICUE_DEMUCS_MODEL",
      "MUSICUE_DEMUCS_DEVICE",
      "MUSICUE_DEMUCS_PYTHON",
      "MUSICUE_DEMUCS_COMMAND",
      "FFMPEG_PATH",
      "FFPROBE_PATH",
      "UV_PATH",
    ] as const) {
      if (value(localOnly)) warn(`${localOnly} is local-only and should be removed from Vercel`);
    }
  }

  process.stdout.write(`Environment profile: ${target}\n`);
  for (const message of passed) process.stdout.write(`  OK    ${message}\n`);
  for (const message of warnings) process.stdout.write(`  WARN  ${message}\n`);
  for (const message of errors) process.stdout.write(`  ERROR ${message}\n`);
  process.stdout.write(`Result: ${errors.length} error(s), ${warnings.length} warning(s)\n`);
  if (errors.length > 0) process.exitCode = 1;
}
