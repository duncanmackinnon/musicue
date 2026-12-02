import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { e2eMediaFile, markSongAsE2EFixture } from "./helpers";

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "musicue-e2e-admin";
const ADMIN_CONFIGURED = Boolean(process.env.ADMIN_PASSWORD_HASH);

type CreatedArrangement = {
  id: string;
  status: string;
  revision: number;
};

async function login(page: Page) {
  // Each browser case gets an independent, documentation-reserved IP so a
  // previous run cannot consume this test's persisted fixed-window bucket.
  const nonce = randomUUID().replaceAll("-", "").slice(0, 16).match(/.{4}/gu)!.join(":");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `2001:db8:${nonce}::` });
  await page.goto("/admin/login");
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel("Administrator password").fill(ADMIN_PASSWORD);
  await expect(page.getByRole("button", { name: "Enter control room" })).toBeEnabled();
  const loginResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/admin/login") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Enter control room" }).click();
  const response = await loginResponse;
  const failureBody = response.ok()
    ? undefined
    : await response.text().catch(() => "response body unavailable after navigation");
  expect(response.ok(), failureBody ? `Admin login failed: ${failureBody}` : "Admin login failed").toBeTruthy();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
  return response;
}

function arrangementPayload(songId: string, syncConfirmed: boolean, includeSeededStems = true) {
  return {
    songId,
    difficulty: "MEDIUM",
    durationMs: 24_000,
    syncConfirmed,
    stems: includeSeededStems ? [
      {
        slot: 1,
        instrument: "Test Pulse",
        label: "Editorial pulse",
        storageKey: "demo/ode-to-joy/stem-01-percussion.wav",
      },
      {
        slot: 2,
        instrument: "Test Lead",
        label: "Editorial lead",
        storageKey: "demo/ode-to-joy/stem-02-bass-synth.wav",
      },
    ] : [],
    hints: [
      { type: "FACT", content: "Editorial fixture hint one", penalty: 75 },
      { type: "FACT", content: "Editorial fixture hint two", penalty: 75 },
      { type: "FACT", content: "Editorial fixture hint three", penalty: 75 },
    ],
  };
}

test.describe("protected administration", () => {
  test.skip(
    !ADMIN_CONFIGURED,
    "Set ADMIN_PASSWORD_HASH and matching E2E_ADMIN_PASSWORD to run protected admin tests.",
  );

  test("password login issues a hardened cookie and opens the editorial workspace", async ({ page, context }) => {
    const loginResponse = await login(page);

    const adminCookie = (await context.cookies()).find((cookie) => cookie.name === "musicue_admin");
    expect(adminCookie).toBeDefined();
    expect(adminCookie?.httpOnly).toBe(true);
    // Playwright WebKit reports `None` for localhost cookies even when the
    // server emitted SameSite=Strict. Assert the authoritative wire header.
    expect(await loginResponse.headerValue("set-cookie")).toMatch(/SameSite=Strict/iu);
    expect(adminCookie?.expires ?? 0).toBeGreaterThan(Date.now() / 1000);

    await page.goto("/admin/catalog");
    await expect(page.getByRole("heading", { name: "Song catalogue" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Catalogue" })).toHaveAttribute("aria-current", "page");
  });

  test("rights blockers prevent publication, a valid original publishes, and schedule collisions return 409", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const headers = { origin: new URL(page.url()).origin };
    const suffix = `${Date.now()}-${test.info().project.name}`.toLocaleLowerCase().replaceAll(/[^a-z0-9]+/g, "-");

    const blockedSongResponse = await page.request.post("/api/admin/catalog", {
      headers,
      data: {
        title: `Unknown Rights ${suffix}`,
        artist: "E2E Fixture Artist",
        slug: `unknown-rights-${suffix}`,
        genre: "Test",
        rights: { status: "RIGHTS_UNKNOWN" },
      },
    });
    expect(blockedSongResponse.status()).toBe(201);
    const blockedSong = await blockedSongResponse.json() as { id: string };

    const ghostMediaPayload = arrangementPayload(blockedSong.id, false);
    ghostMediaPayload.stems[0]!.storageKey = `quarantine/e2e-${suffix}/ghost.wav`;
    const ghostMediaResponse = await page.request.post("/api/admin/arrangements", {
      headers,
      data: ghostMediaPayload,
    });
    expect(ghostMediaResponse.status()).toBe(404);
    await expect(ghostMediaResponse.json()).resolves.toMatchObject({
      error: { code: "MEDIA_UNAVAILABLE" },
    });

    const blockedArrangementResponse = await page.request.post("/api/admin/arrangements", {
      headers,
      data: arrangementPayload(blockedSong.id, false),
    });
    expect(blockedArrangementResponse.status()).toBe(201);
    const blockedArrangement = await blockedArrangementResponse.json() as CreatedArrangement;
    const blockedPublish = await page.request.patch(`/api/admin/arrangements/${blockedArrangement.id}`, {
      headers,
      data: { publish: true },
    });
    expect(blockedPublish.status()).toBe(422);
    const blockedReport = await blockedPublish.json() as {
      valid: boolean;
      issues: Array<{ code: string }>;
    };
    expect(blockedReport.valid).toBe(false);
    expect(blockedReport.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["RIGHTS_BLOCKED", "SYNC_CONFIRMATION"]),
    );

    const validTitle = `Original Signal ${suffix}`;
    const validSongResponse = await page.request.post("/api/admin/catalog", {
      headers,
      data: {
        title: validTitle,
        artist: "E2E Fixture Artist",
        slug: `original-signal-${suffix}`,
        releaseYear: 2024,
        youtubeVideoId: randomUUID().replaceAll("-", "").slice(0, 11),
        genre: "Test",
        rights: {
          status: "ORIGINAL",
          creatorOwner: "MusiCue E2E fixture owner",
          rationale: "Fresh deterministic browser-test arrangement.",
        },
      },
    });
    expect(validSongResponse.status()).toBe(201);
    const validSong = await validSongResponse.json() as { id: string };
    const restoreSongVisibility = markSongAsE2EFixture(validSong.id);

    try {
      const validArrangementResponse = await page.request.post("/api/admin/arrangements", {
        headers,
        data: arrangementPayload(validSong.id, true, false),
      });
      expect(validArrangementResponse.status()).toBe(201);
      const validArrangement = await validArrangementResponse.json() as CreatedArrangement;

      await page.goto(`/admin/arrangements/${validArrangement.id}`);
      await expect(page.getByRole("heading", { name: validTitle, exact: true })).toBeVisible();
      await page.locator("#stem-upload").setInputFiles([
        e2eMediaFile("demo/ode-to-joy/stem-01-percussion.wav"),
        e2eMediaFile("demo/ode-to-joy/stem-02-bass-synth.wav"),
      ]);
      const uploadedLayers = page.locator('section[aria-labelledby="layers-heading"] ol > li');
      await expect(uploadedLayers).toHaveCount(2, { timeout: 45_000 });
      await expect(uploadedLayers.nth(0)).toContainText("stem 01 percussion");
      await expect(uploadedLayers.nth(1)).toContainText("stem 02 bass synth");
      await expect(page.getByRole("button", { name: "1–2", exact: true })).toBeEnabled();

      const reorderResponse = page.waitForResponse((response) =>
        response.url().endsWith(`/api/admin/arrangements/${validArrangement.id}/stems/reorder`) &&
        response.request().method() === "PATCH",
      );
      await page.getByRole("button", { name: /Move stem 01 percussion down/i }).click();
      expect((await reorderResponse).ok()).toBeTruthy();
      await expect(uploadedLayers.nth(0)).toContainText("stem 02 bass synth");

      const validPublish = await page.request.patch(`/api/admin/arrangements/${validArrangement.id}`, {
        headers,
        data: { publish: true },
      });
      expect(validPublish.status()).toBe(200);
      const published = await validPublish.json() as CreatedArrangement;
      expect(published.status).toBe("PUBLISHED");

      const immutableCatalogue = await page.request.patch(`/api/admin/catalog/${validSong.id}`, {
        headers,
        data: {
          title: `${validTitle} altered`,
          answerVariants: ["A post-publication answer"],
          rights: {
            status: "ORIGINAL",
            creatorOwner: "A different purported owner",
            rationale: "This mutation must be rejected once an arrangement is published.",
          },
        },
      });
      expect(immutableCatalogue.status()).toBe(409);
      await expect(immutableCatalogue.json()).resolves.toMatchObject({
        error: { code: "IMMUTABLE_PUBLISHED_CATALOGUE" },
      });

      const scheduleResponse = await page.request.get("/api/admin/schedule");
      expect(scheduleResponse.ok()).toBeTruthy();
      const schedulePayload = await scheduleResponse.json() as {
        schedule: Array<{ dateKey: string }>;
        availableArrangements: Array<{ id: string; title: string }>;
      };
      expect(schedulePayload.schedule.length, "The demo seed should schedule at least one daily puzzle").toBeGreaterThan(0);
      const occupied = schedulePayload.schedule[0]!;
      const publishedRevision = schedulePayload.availableArrangements.find((item) => item.title === validTitle);
      expect(publishedRevision, "The newly published revision should be schedulable").toBeDefined();

      const collision = await page.request.post("/api/admin/schedule", {
        headers,
        data: {
          dateKey: occupied.dateKey,
          revisionId: publishedRevision!.id,
          published: true,
        },
      });
      expect(collision.status()).toBe(409);
      await expect(collision.json()).resolves.toMatchObject({
        error: { code: "SCHEDULE_COLLISION" },
      });
    } finally {
      restoreSongVisibility();
    }
  });
});
