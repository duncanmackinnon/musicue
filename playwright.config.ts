import { defineConfig, devices } from "@playwright/test";
import {
  configureE2EEnvironment,
  E2E_DATABASE_URL,
  E2E_MEDIA_ROOT,
  E2E_PORT,
} from "./scripts/e2e-environment";

const e2eEnvironment = configureE2EEnvironment();
const port = E2E_PORT;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  // The browser suite mutates one intentionally simple local SQLite fixture.
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  // App Router dev compilation can delay the first rendered assertion for a
  // route even after its API mutation has completed.
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: process.env.CI
      ? `pnpm test:e2e:prepare && pnpm build && pnpm start --port ${port}`
      : `pnpm test:e2e:prepare && pnpm dev --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...e2eEnvironment,
      DATABASE_KIND: "sqlite",
      DATABASE_URL: E2E_DATABASE_URL,
      SESSION_SECRET:
        process.env.SESSION_SECRET ?? "test-session-secret-with-more-than-32-characters",
      TOKEN_HASH_SECRET:
        process.env.TOKEN_HASH_SECRET ?? "test-hash-secret-with-more-than-32-characters",
      ADMIN_PASSWORD_HASH: process.env.ADMIN_PASSWORD_HASH ?? "",
      ALLOW_DEMO_CATALOGUE: "true",
      MEDIA_STORAGE: "filesystem",
      MEDIA_ROOT: E2E_MEDIA_ROOT,
      NEXT_PUBLIC_APP_URL: `http://localhost:${port}`,
    },
  },
});
