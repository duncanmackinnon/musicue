import { expect, test } from "@playwright/test";

import {
  clickAttemptAction,
  expectSeeded,
  openDaily,
  submitGuess,
  submitSelectedGuess,
  todayAnswerFromSeed,
  type AttemptSnapshotFixture,
} from "./helpers";

test.describe("daily attempt lifecycle", () => {
  test.beforeEach(async ({ page }) => {
    await expectSeeded(page);
  });

  test("wrong answer reveals a cue, manual reveal spends points, correct answer survives reload", async ({ page }) => {
    const answer = todayAnswerFromSeed();
    await openDaily(page);

    await expect(page.getByLabel("Song clues")).toContainText("Released");
    await expect(page.getByRole("heading", { name: answer, exact: true })).not.toBeVisible();

    const wrong = await submitGuess(page, "Definitely Not This Public Domain Tune");
    expect(wrong.ok(), await wrong.text()).toBeTruthy();
    await expect(page.getByText("Miss 1", { exact: true })).toBeVisible();
    await expect(page.getByText("825", { exact: true })).toBeVisible();

    const manualReveal = await clickAttemptAction(page, /^Next\b/u, "reveal");
    expect(manualReveal.ok(), await manualReveal.text()).toBeTruthy();
    await expect(page.getByText("700", { exact: true })).toBeVisible();

    const correct = await submitSelectedGuess(page, answer);
    expect(correct.ok(), await correct.text()).toBeTruthy();
    await expect(page.getByRole("heading", { name: answer, exact: true })).toBeVisible();
    await expect(page.getByLabel("Song clues")).not.toBeVisible();
    await expect(page.getByLabel("Song details")).not.toBeVisible();
    await expect(page.getByRole("region", { name: answer }).getByText(/700\s*\/\s*1,000/u)).toBeVisible();
    await expect(
      page.getByRole("region", { name: answer }).locator("p").filter({ hasText: /1 miss/i }),
    ).toBeVisible();

    const completedUrl = page.url();
    await page.reload();
    await expect(page).toHaveURL(completedUrl);
    await expect(page.getByRole("heading", { name: answer, exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: /^All \d+ layers available$/u })).toBeVisible();
  });

  test("a normalized duplicate is penalty-free and giving up on the final cue fails at zero", async ({ page }) => {
    await openDaily(page);

    const firstWrong = await submitGuess(page, "A Song That Does Not Exist");
    expect(firstWrong.ok(), await firstWrong.text()).toBeTruthy();
    await expect(page.getByText("Miss 1", { exact: true })).toBeVisible();
    await expect(page.getByText("825", { exact: true })).toBeVisible();

    const duplicate = await submitGuess(page, "  A song that does not exist!!!  ");
    expect(duplicate.status()).toBe(409);
    await expect(page.getByLabel("Answer controls").getByRole("alert")).toContainText(/already been tried/i);
    await expect(page.getByText("825", { exact: true })).toBeVisible();
    await expect(page.getByText("Miss 1", { exact: true })).toBeVisible();

    const nextCue = page.getByRole("button", { name: /^Next\b/u });
    const giveUpButton = page.getByRole("button", { name: "Give up" });
    for (let index = 0; index < 6 && !await giveUpButton.isVisible().catch(() => false); index += 1) {
      await expect(nextCue).toBeVisible();
      const revealResponse = await clickAttemptAction(page, /^Next\b/u, "reveal");
      const revealSnapshot = await revealResponse.json() as AttemptSnapshotFixture;
      expect(revealResponse.ok(), JSON.stringify(revealSnapshot)).toBeTruthy();
      await expect(page.getByRole("list", {
        name: `${revealSnapshot.revealedCount} of ${revealSnapshot.puzzle.slots.length} instrument layers revealed`,
      })).toBeVisible();
    }
    await expect(giveUpButton).toBeVisible();
    const giveUp = await clickAttemptAction(page, "Give up", "reveal");
    expect(giveUp.ok(), await giveUp.text()).toBeTruthy();

    await expect(page.getByRole("heading", { name: "Full mix", exact: true })).toBeVisible();
    await expect(page.getByText(/0\s*\/\s*1,000/)).toBeVisible();
    await expect(page.getByRole("list", { name: /^All \d+ layers available$/u })).toBeVisible();
  });
});
