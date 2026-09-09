import { expect, test } from "@playwright/test";

import { expectSeeded, type AttemptSnapshotFixture } from "./helpers";

test("restores protected active and scored party rounds after refresh", async ({ page }) => {
  test.setTimeout(60_000);
  await expectSeeded(page);
  await page.goto("/party");
  await page.getByLabel("Team 1 name").fill("Refresh North");
  await page.getByLabel("Team 2 name").fill("Refresh South");
  await page.getByLabel("Rounds").selectOption("1");
  const createResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/party/session" &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start party" }).click();
  const created = await createResponsePromise;
  expect(created.ok(), `Party creation failed: ${await created.text()}`).toBeTruthy();
  await expect(page).toHaveURL(/\/party\/[a-zA-Z0-9_-]+$/u, { timeout: 15_000 });

  const startResponsePromise = page.waitForResponse((response) =>
    /\/api\/party\/session\/[^/]+\/round$/u.test(new URL(response.url()).pathname) &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start round 1" }).click();
  const startPayload = await (await startResponsePromise).json() as {
    attempt: AttemptSnapshotFixture;
  };
  const initial = startPayload.attempt;
  await expect(page.getByText("Available score", { exact: true })).toBeVisible({ timeout: 15_000 });

  const activeRestore = await page.request.get(`/api/attempts/${initial.id}`);
  expect(activeRestore.ok()).toBeTruthy();
  const activeSnapshot = await activeRestore.json() as AttemptSnapshotFixture;
  expect(activeSnapshot.status).toBe("ACTIVE");
  expect(activeSnapshot.result).toBeUndefined();
  await page.reload();
  await expect(page.getByText("Available score", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Reveal next layer|Reveal answer/u })).toBeEnabled();

  // Simulate a refresh/crash after the protected server attempt completes but
  // before the host's local AWARD/SKIP event can be persisted.
  const terminalResponse = await page.request.post(
    `/api/attempts/${initial.id}/reveal`,
    {
      data: {
        requestId: `party-refresh-${Date.now()}`,
        expectedVersion: activeSnapshot.version,
        giveUp: true,
      },
    },
  );
  expect(terminalResponse.ok(), await terminalResponse.text()).toBeTruthy();
  const terminal = await terminalResponse.json() as AttemptSnapshotFixture;
  expect(terminal.status).toBe("FAILED");
  expect(terminal.result?.answer.title).toBeTruthy();

  const terminalActiveRestorePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/attempts/${initial.id}` &&
    response.request().method() === "GET",
  );
  await page.reload();
  await terminalActiveRestorePromise;
  await expect(page.getByText("Protected answer restored", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(terminal.result!.answer.title, { exact: true })).toBeVisible();

  const persistedParty = await page.evaluate(() =>
    Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.getItem(localStorage.key(index) ?? "") ?? "",
    ).join("\n"),
  );
  expect(persistedParty).not.toContain(terminal.result!.answer.title);
  expect(persistedParty).not.toContain(terminal.result!.answer.artist);

  await page.getByRole("button", { name: /Refresh South.*Buzz/iu }).click();
  await page.getByLabel("Points").fill("515");
  await page.getByRole("button", { name: /Correct.*award/iu }).click();
  await expect(page.getByRole("heading", { name: /Refresh South scores 515/iu })).toBeVisible();

  await page.reload();
  const scoredRestore = await page.request.get(`/api/attempts/${initial.id}`);
  expect(scoredRestore.ok()).toBeTruthy();
  const scoredSnapshot = await scoredRestore.json() as AttemptSnapshotFixture;
  expect(scoredSnapshot.status).toBe("FAILED");
  await expect(page.getByText(scoredSnapshot.result!.answer.title, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show leaderboard" })).toBeEnabled();
});
