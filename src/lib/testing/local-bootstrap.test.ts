import { fileURLToPath } from "node:url";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { planLocalEnvironment } from "../../../scripts/bootstrap-local-runner";
import { toFileImportSpecifier } from "../../../scripts/lib/module-specifier.mjs";

const template = `DATABASE_KIND="sqlite"
DATABASE_URL="file:./prisma/dev.db"
PUZZLE_TIME_ZONE="UTC"
SESSION_SECRET="replace-with-at-least-32-random-characters"
ADMIN_PASSWORD_HASH=""
TOKEN_HASH_SECRET="replace-with-another-random-secret"
MEDIA_STORAGE="filesystem"
MEDIA_ROOT="var/media"
NEXT_PUBLIC_APP_URL="http://localhost:3000"
ALLOW_DEMO_CATALOGUE="false"
PRIVATE_LIBRARY_MODE="false"
PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS="false"
PRIVATE_LIBRARY_SOURCE_ROOT="var/source-audio/private"
MUSICUE_DEMUCS_MODEL="htdemucs_ft"
MUSICUE_DEMUCS_DEVICE="auto"
YOUTUBE_API_KEY=""
`;

describe("local bootstrap environment planning", () => {
  it("uses a file URL for Node import hooks on Windows and POSIX", () => {
    const loaderPath = path.resolve("node_modules", "tsx", "dist", "loader.mjs");
    const specifier = toFileImportSpecifier(loaderPath);

    expect(new URL(specifier).protocol).toBe("file:");
    expect(fileURLToPath(specifier)).toBe(loaderPath);
  });

  it("materializes independent secrets and a usable admin hash", () => {
    const plan = planLocalEnvironment(null, template);

    expect(plan.changed).toBe(true);
    expect(plan.values.SESSION_SECRET).toHaveLength(43);
    expect(plan.values.TOKEN_HASH_SECRET).toHaveLength(43);
    expect(plan.values.SESSION_SECRET).not.toBe(plan.values.TOKEN_HASH_SECRET);
    expect(plan.values.ADMIN_PASSWORD_HASH).toMatch(/^scrypt:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/u);
    expect(plan.generatedAdminPassword).toHaveLength(24);
  });

  it("preserves an already-complete local profile byte for byte", () => {
    const first = planLocalEnvironment(null, template);
    const second = planLocalEnvironment(first.source, template);

    expect(second.changed).toBe(false);
    expect(second.source).toBe(first.source);
    expect(second.generatedAdminPassword).toBeUndefined();
  });

  it("preserves external credentials while enabling the requested private mode", () => {
    const initial = planLocalEnvironment(null, template);
    const withKey = initial.source.replace('YOUTUBE_API_KEY=""', 'YOUTUBE_API_KEY="external-key"');
    const plan = planLocalEnvironment(withKey, template, { privateLibraryMode: true });

    expect(plan.values.YOUTUBE_API_KEY).toBe("external-key");
    expect(plan.values.PRIVATE_LIBRARY_MODE).toBe("true");
  });

  it("rotates the admin credential only when explicitly requested", () => {
    const initial = planLocalEnvironment(null, template);
    const preserved = planLocalEnvironment(initial.source, template);
    const rotated = planLocalEnvironment(initial.source, template, { resetAdminPassword: true });

    expect(preserved.values.ADMIN_PASSWORD_HASH).toBe(initial.values.ADMIN_PASSWORD_HASH);
    expect(preserved.generatedAdminPassword).toBeUndefined();
    expect(rotated.values.ADMIN_PASSWORD_HASH).not.toBe(initial.values.ADMIN_PASSWORD_HASH);
    expect(rotated.generatedAdminPassword).toHaveLength(24);
  });

  it("refuses deployment providers and unsafe local paths", () => {
    expect(() => planLocalEnvironment(
      template.replace('DATABASE_KIND="sqlite"', 'DATABASE_KIND="postgresql"'),
      template,
    )).toThrow(/refuses to overwrite DATABASE_KIND/u);
    expect(() => planLocalEnvironment(
      template.replace('MEDIA_ROOT="var/media"', 'MEDIA_ROOT="../media"'),
      template,
    )).toThrow(/MEDIA_ROOT/u);
  });

  it("refuses duplicate managed assignments instead of guessing precedence", () => {
    expect(() => planLocalEnvironment(`${template}DATABASE_KIND="postgresql"\n`, template))
      .toThrow(/more than once/u);
  });
});
