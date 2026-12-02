import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import {
  expectMinimumTarget,
  expectNoAnswerLeak,
  expectNoHorizontalOverflow,
  expectSeeded,
  openDaily,
  responseText,
  todayAnswerFromSeed,
  type AttemptSnapshotFixture,
} from "./helpers";

async function expectA11y(page: Page, route: string) {
  await page.goto(route);
  await expect(page.locator("main").first()).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations, `${route} has automatic WCAG A/AA violations`).toEqual([]);
}

test.describe("answer secrecy", () => {
  test.beforeEach(async ({ page }) => {
    await expectSeeded(page);
  });

  test("active API, HTML, and RSC responses contain no answer or storage identifiers", async ({ page }) => {
    const flightBodies: Array<Promise<string>> = [];
    page.on("response", (response) => {
      const contentType = response.headers()["content-type"] ?? "";
      if (contentType.includes("text/x-component") && response.url().includes("/play/today")) {
        // Next may cancel a speculative prefetch when the real navigation wins.
        flightBodies.push(response.text().catch(() => ""));
      }
    });

    await page.goto("/");
    await page.getByRole("link", { name: "Today", exact: true }).click();
    await expect(page).toHaveURL(/\/play\/today$/u);
    await expect(page.getByRole("combobox", { name: "Name that song" })).toBeVisible();

    expectNoAnswerLeak(await page.content(), "active rendered HTML");
    const resolvedFlights = (await Promise.all(flightBodies)).filter(Boolean);
    expect(resolvedFlights.length, "Client navigation should produce an App Router RSC response").toBeGreaterThan(0);
    resolvedFlights.forEach((body, index) => expectNoAnswerLeak(body, `RSC response ${index + 1}`));

    const puzzleResponse = await page.request.get("/api/puzzles/today");
    expect(puzzleResponse.ok()).toBeTruthy();
    expectNoAnswerLeak(await responseText(puzzleResponse), "today puzzle API");

    const attemptResponse = await page.request.post("/api/attempts/daily", { data: {} });
    expect(attemptResponse.ok()).toBeTruthy();
    const attemptText = await responseText(attemptResponse);
    expectNoAnswerLeak(attemptText, "active attempt start API");
    const attempt = JSON.parse(attemptText) as AttemptSnapshotFixture;
    expect(attempt.status).toBe("ACTIVE");
    expect(attempt.media).toHaveLength(1);
    expect(attempt.media[0]?.url).toMatch(/^\/api\/media\/[A-Za-z0-9._~-]+$/);

    const restoreResponse = await page.request.get(`/api/attempts/${attempt.id}`);
    expect(restoreResponse.ok()).toBeTruthy();
    expectNoAnswerLeak(await responseText(restoreResponse), "active attempt restore API");
  });
});

test.describe("keyboard and accessible presentation", () => {
  test("core public routes have no automatic WCAG A/AA violations", async ({ page }) => {
    for (const route of ["/", "/how-to-play", "/practice", "/packs"]) {
      await expectA11y(page, route);
    }
  });

  test("the daily combobox can be completed with the keyboard alone", async ({ page }, testInfo) => {
    await expectSeeded(page);
    await openDaily(page);

    const skipLink = page.getByRole("link", { name: "Skip to content" });
    if (testInfo.project.name === "webkit") {
      // Playwright WebKit follows Safari's system preference for whether Tab
      // stops on links, so establish the initial focus explicitly there.
      await skipLink.focus();
    } else {
      for (let index = 0; index < 10 && !await skipLink.evaluate((element) => element === document.activeElement); index += 1) {
        await page.keyboard.press("Tab");
      }
    }
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    const input = page.getByRole("combobox", { name: "Name that song" });
    for (let index = 0; index < 30 && !await input.evaluate((element) => element === document.activeElement); index += 1) {
      await page.keyboard.press("Tab");
    }
    await expect(input).toBeFocused();

    const answer = todayAnswerFromSeed();
    await page.keyboard.type(answer);
    await expect(page.getByRole("listbox", { name: "Song suggestions" })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const resultHeading = page.getByRole("heading", { name: answer, exact: true });
    const submit = page.getByRole("button", { name: "Submit guess" });
    if (!await resultHeading.isVisible().catch(() => false) && await submit.isEnabled()) {
      await page.keyboard.press("Tab");
      await expect(submit).toBeFocused();
      await page.keyboard.press("Enter");
    }
    await expect(resultHeading).toBeVisible({ timeout: 15_000 });
  });

  test("OS and in-game reduced-motion preferences both suppress animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const duration = await page.getByRole("link", { name: "Today", exact: true }).evaluate((element) =>
      getComputedStyle(element).transitionDuration,
    );
    expect(Number.parseFloat(duration)).toBeLessThanOrEqual(0.001);

    await page.getByRole("button", { name: "Open settings" }).click();
    const reduceMotion = page.getByRole("switch", { name: /Reduce motion/i });
    await expect(reduceMotion).toHaveAttribute("data-state", "unchecked");
    await reduceMotion.click();
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "true");
  });

  test("320px through desktop layouts do not overflow and game controls retain 48px targets", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Viewport matrix runs once in desktop Chromium.");
    await expectSeeded(page);

    for (const viewport of [
      { width: 320, height: 700 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await expectNoHorizontalOverflow(page);
      await expect(page.getByRole("link", { name: "Today", exact: true })).toBeVisible();
    }

    await page.setViewportSize({ width: 320, height: 700 });
    await openDaily(page);
    await expectNoHorizontalOverflow(page);
    await expectMinimumTarget(page.getByRole("combobox", { name: "Name that song" }));
    await expectMinimumTarget(page.getByRole("button", { name: "Submit guess" }));
    await expectMinimumTarget(page.getByRole("button", { name: /Hint/ }));
    await expectMinimumTarget(page.getByRole("button", { name: "Next cue" }));
    await expectMinimumTarget(page.getByRole("button", { name: /Play mix|Tap to replay|Resume mix/ }));
  });
});

test.describe("manifest, service worker, and reconnect state", () => {
  test("manifest metadata and service-worker cache allowlist are installable and privacy-safe", async ({ request }) => {
    const manifestResponse = await request.get("/manifest.webmanifest");
    expect(manifestResponse.ok()).toBeTruthy();
    expect(manifestResponse.headers()["content-type"]).toContain("application/manifest+json");
    const manifest = await manifestResponse.json() as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      icons: Array<{ src: string; purpose?: string }>;
    };
    expect(manifest).toMatchObject({
      short_name: "MusiCue",
      start_url: "/play/today",
      display: "standalone",
    });
    expect(manifest.name).toContain("MusiCue");
    expect(manifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: "/brand/icon.svg", purpose: "any" }),
      expect.objectContaining({ src: "/brand/icon-maskable.svg", purpose: "maskable" }),
    ]));

    const workerResponse = await request.get("/sw.js");
    expect(workerResponse.ok()).toBeTruthy();
    expect(workerResponse.headers()["cache-control"]).toContain("no-store");
    const worker = await workerResponse.text();
    expect(worker).toContain("/_next/static/");
    expect(worker).toContain("/how-to-play");
    expect(worker).not.toContain('"/api/');
    expect(worker).not.toContain('"/play/today"');
    expect(worker).not.toContain('"/admin');
  });

  test("an offline tab clearly asks the player to reconnect and clears after recovery", async ({ page, context }) => {
    await page.goto("/how-to-play");
    await context.setOffline(true);
    await expect(page.getByRole("status")).toContainText(/offline.*reconnect/i);
    await context.setOffline(false);
    await expect(page.getByText(/offline.*reconnect/i)).toBeHidden();
  });
});
