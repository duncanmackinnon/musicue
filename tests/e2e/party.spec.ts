import { expect, test } from "@playwright/test";

import { clickAttemptAction, expectSeeded, type AttemptSnapshotFixture } from "./helpers";

test.describe("local party host flow", () => {
  test.beforeEach(async ({ page }) => {
    await expectSeeded(page);
  });

  test("lockout, manual award, leaderboard override, and refresh restoration", async ({ page }) => {
    await page.goto("/party");
    await page.getByLabel("Team 1 name").fill("Signal North");
    await page.getByLabel("Team 2 name").fill("Signal South");
    await page.getByLabel("Rounds").selectOption("1");
    const createResponse = page.waitForResponse((response) =>
      response.url().endsWith("/api/party/session") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Start party" }).click();
    const created = await createResponse;
    expect(created.ok(), `Party creation failed: ${await created.text()}`).toBeTruthy();

    await expect(page).toHaveURL(/\/party\/[a-zA-Z0-9_-]+$/, { timeout: 15_000 });
    const partyUrl = page.url();
    const startRoundResponse = page.waitForResponse((response) =>
      /\/api\/party\/session\/[^/]+\/round$/u.test(new URL(response.url()).pathname) &&
      response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Start round 1" }).click();
    const startedRound = await startRoundResponse;
    expect(startedRound.ok(), `Party round failed: ${await startedRound.text()}`).toBeTruthy();
    await expect(page.getByText("Available score", { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /Signal North.*Buzz/i }).click();
    await expect(page.getByLabel("Round stage").getByText("Signal North buzzed", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Wrong.*lock out/i }).click();
    const northBuzzer = page.getByRole("button", { name: /Signal North.*Locked this layer/i });
    await expect(northBuzzer).toBeDisabled();

    const revealResponse = await clickAttemptAction(page, "Reveal next layer", "reveal");
    expect(revealResponse.ok(), await revealResponse.text()).toBeTruthy();
    await expect(page.getByRole("button", { name: /Signal North.*Buzz/i })).toBeEnabled();

    await page.getByRole("button", { name: /Signal South.*Buzz/i }).click();
    await page.getByLabel("Points").fill("640");
    const roundStage = page.getByLabel("Round stage");
    await expect(roundStage.getByText("Answer", { exact: true })).toHaveCount(0);
    const terminalResponse = page.waitForResponse((response) =>
      /\/api\/attempts\/[^/]+\/reveal$/u.test(new URL(response.url()).pathname) &&
      response.request().method() === "POST",
    );
    await page.getByRole("button", { name: /Correct.*award/i }).click();
    const terminal = await terminalResponse;
    const terminalSnapshot = await terminal.json() as AttemptSnapshotFixture;
    expect(terminal.ok(), JSON.stringify(terminalSnapshot)).toBeTruthy();
    expect(terminalSnapshot.status).toBe("FAILED");
    expect(terminalSnapshot.result?.answer.title).toBeTruthy();
    await expect(page.getByRole("heading", { name: /Signal South scores 640/i })).toBeVisible();
    await expect(roundStage.getByText(terminalSnapshot.result!.answer.title, { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /Show leaderboard/i }).click();
    await expect(page.getByRole("heading", { name: "Leaderboard", exact: true })).toBeVisible();
    await expect(page.getByLabel("Signal South total score")).toHaveValue("640");

    await page.reload();
    await expect(page).toHaveURL(partyUrl);
    await expect(page.getByRole("heading", { name: "Leaderboard", exact: true })).toBeVisible();
    await expect(page.getByLabel("Signal South total score")).toHaveValue("640");

    await page.getByLabel("Signal North total score").fill("700");
    await expect(page.getByText("Signal North set to 700 points", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Finish party/i }).click();
    await expect(page.getByRole("heading", { name: "Final scores", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /the show/i })).toBeVisible();
  });
});
