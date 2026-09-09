import path from "node:path";

import { describe, expect, it } from "vitest";
import {
  assertSafeE2EDatabaseUrl,
  assertSafeE2EMediaRoot,
  configureE2EEnvironment,
  E2E_DATABASE_URL,
  E2E_MEDIA_ROOT,
  PROJECT_ROOT,
} from "../../../scripts/e2e-environment";

describe("Playwright storage isolation", () => {
  it("accepts only the canonical database under var/test", () => {
    expect(assertSafeE2EDatabaseUrl(E2E_DATABASE_URL)).toBe(
      path.join(PROJECT_ROOT, "var", "test", "musicue-e2e.db"),
    );
    expect(() => assertSafeE2EDatabaseUrl("file:./prisma/dev.db")).toThrow(/dev\.db/u);
    expect(() => assertSafeE2EDatabaseUrl("file:./elsewhere/e2e.db")).toThrow(/outside var\/test/u);
  });

  it("accepts only the canonical media root under var/test", () => {
    expect(assertSafeE2EMediaRoot(E2E_MEDIA_ROOT)).toBe(
      path.join(PROJECT_ROOT, "var", "test", "media-e2e"),
    );
    expect(() => assertSafeE2EMediaRoot("var/media")).toThrow(/var\/media/u);
    expect(() => assertSafeE2EMediaRoot("../media-e2e")).toThrow(/outside var\/test/u);
  });

  it("hard-sets the isolated providers and paths", () => {
    const environment: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    configureE2EEnvironment(environment);
    expect(environment).toMatchObject({
      MUSICUE_E2E: "true",
      DATABASE_KIND: "sqlite",
      DATABASE_URL: E2E_DATABASE_URL,
      MEDIA_STORAGE: "filesystem",
      MEDIA_ROOT: E2E_MEDIA_ROOT,
      ALLOW_DEMO_CATALOGUE: "true",
    });
  });

  it("refuses inherited non-test providers before overriding them", () => {
    expect(() => configureE2EEnvironment({ NODE_ENV: "test", DATABASE_KIND: "postgresql" })).toThrow(/non-SQLite/u);
    expect(() => configureE2EEnvironment({ NODE_ENV: "test", MEDIA_STORAGE: "blob" })).toThrow(/non-filesystem/u);
  });
});
