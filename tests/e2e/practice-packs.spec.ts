import { expect, test } from "@playwright/test";

import {
  attemptRevisionId,
  expectSeeded,
  expectedPackRevisionIds,
  submitSelectedGuess,
  type AttemptSnapshotFixture,
} from "./helpers";

test.describe("practice and packs", () => {
  test.beforeEach(async ({ page }) => {
    await expectSeeded(page);
  });

  test("practice filters choose a unique catalogue lane and never create a daily streak", async ({ page }) => {
    await page.goto("/practice");
    await page.getByText("Filters", { exact: true }).click();
    await expect(page.getByRole("option", { name: "Rock", exact: true })).toBeAttached();
    await expect(page.getByRole("option", { name: "2000s", exact: true })).toBeAttached();
    await page.getByLabel("Difficulty").selectOption("HARD");

    const selectionRequest = page.waitForRequest((request) =>
      request.url().endsWith("/api/practice/select") && request.method() === "POST",
    );
    const selectionResponse = page.waitForResponse((response) =>
      response.url().endsWith("/api/practice/select") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Start practice" }).click();
    const body = (await selectionRequest).postDataJSON() as { difficulty?: string };
    expect(body).toMatchObject({ difficulty: "HARD" });
    const response = await selectionResponse;
    expect(response.ok(), `Practice selection failed: ${await response.text()}`).toBeTruthy();

    await expect(page).toHaveURL(/\/play\/practice\//, { timeout: 15_000 });
    await expect(page.getByRole("combobox", { name: "Name that song" })).toBeVisible({ timeout: 15_000 });
    const solveResponse = await submitSelectedGuess(page, "The Entertainer");
    const solved = await solveResponse.json() as AttemptSnapshotFixture;
    expect(solveResponse.ok(), JSON.stringify(solved)).toBeTruthy();
    expect(solved.result?.streak).toBe(0);
    await expect(page.getByRole("heading", { name: "The Entertainer", exact: true })).toBeVisible();
    await expect(page.getByText(/day streak/i)).toHaveCount(0);

    await page.goto("/statistics");
    await expect(page.getByRole("heading", { name: "Your stats", exact: true })).toBeVisible();
    await expect(page.getByText("0 daily", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Daily history" }).click();
    await expect(page.getByText(/practice plays are logged/i)).toBeVisible();
  });

  test("a seeded pack selects its arrangements in order without replacement", async ({ page }) => {
    await page.goto("/packs");
    await expect(page.getByRole("heading", { name: "Packs", exact: true })).toBeVisible();
    const packDetailResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/packs/demo-classics" &&
      response.request().method() === "GET",
    );
    await page.getByRole("link", { name: /Demo Classics/i }).click();
    await expect(page).toHaveURL(/\/packs\/demo-classics$/, { timeout: 15_000 });
    const detailResponse = await packDetailResponse;
    expect(detailResponse.ok(), `Pack detail failed: ${await detailResponse.text()}`).toBeTruthy();
    await expect(page.getByRole("heading", { name: "Demo Classics", exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: /pack puzzles completed$/i })).toBeVisible({ timeout: 15_000 });

    const expectedOrder = expectedPackRevisionIds();
    expect(expectedOrder.length, "The seeded demo-classics pack should contain five revisions").toBeGreaterThanOrEqual(5);

    const attempts: AttemptSnapshotFixture[] = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await page.request.post("/api/practice/select", {
        data: { packSlug: "demo-classics" },
      });
      expect(response.ok()).toBeTruthy();
      attempts.push(await response.json() as AttemptSnapshotFixture);
    }

    expect(new Set(attempts.map((attempt) => attempt.id)).size).toBe(3);
    expect(attempts.map((attempt) => attemptRevisionId(attempt.id))).toEqual(expectedOrder.slice(0, 3));
  });
});
