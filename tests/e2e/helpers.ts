import Database from "better-sqlite3";
import { expect, type APIResponse, type Locator, type Page } from "@playwright/test";
import {
  assertSafeE2EDatabaseUrl,
  E2E_DATABASE_URL,
  resolveE2EMediaFile,
} from "../../scripts/e2e-environment";

export const DEMO_ANSWERS = [
  "Ode to Joy",
  "Greensleeves",
  "Frère Jacques",
  "Frere Jacques",
  "The Entertainer",
  "Twinkle, Twinkle, Little Star",
] as const;

export const DEMO_ARTISTS = [
  "Ludwig van Beethoven",
  "Traditional English",
  "Traditional French",
  "Scott Joplin",
] as const;

export const SENSITIVE_RESPONSE_KEYS = [
  "songId",
  "arrangementId",
  "revisionId",
  "acceptedVariants",
  "answerVariants",
  "artistAliases",
  "storageKey",
  "artworkPath",
] as const;

export type AttemptSnapshotFixture = {
  id: string;
  mode: "DAILY" | "PRACTICE" | "PARTY";
  status: "ACTIVE" | "SOLVED" | "FAILED";
  version: number;
  revealedCount: number;
  score: number;
  puzzle: {
    puzzleKey: string;
    slots: Array<{ slot: number; instrument: string; label: string }>;
  };
  media: Array<{ slot: number; url: string; expiresAt: string }>;
  result?: {
    answer: { title: string; artist: string };
    score: number;
    streak: number;
  };
};

function sqlitePath() {
  return assertSafeE2EDatabaseUrl(process.env.DATABASE_URL ?? E2E_DATABASE_URL);
}

export const e2eMediaFile = resolveE2EMediaFile;

export function todayAnswerFromSeed(): string {
  if (process.env.E2E_TODAY_ANSWER) return process.env.E2E_TODAY_ANSWER;
  const filename = sqlitePath();

  try {
    const database = new Database(filename, { readonly: true, fileMustExist: true });
    const dateKey = process.env.E2E_DATE_KEY ?? new Date().toISOString().slice(0, 10);
    const answer = database.prepare(`
      SELECT Song.title AS title
      FROM DailyPuzzle
      JOIN ArrangementRevision ON ArrangementRevision.id = DailyPuzzle.revisionId
      JOIN Arrangement ON Arrangement.id = ArrangementRevision.arrangementId
      JOIN Song ON Song.id = Arrangement.songId
      WHERE DailyPuzzle.dateKey = ? AND DailyPuzzle.published = 1
      LIMIT 1
    `).get(dateKey) as { title?: string } | undefined;
    database.close();
    return answer?.title ?? "Ode to Joy";
  } catch {
    return "Ode to Joy";
  }
}

export function expectedPackRevisionIds(packSlug = "demo-classics"): string[] {
  const filename = sqlitePath();
  try {
    const database = new Database(filename, { readonly: true, fileMustExist: true });
    const rows = database.prepare(`
      SELECT PackItem.revisionId AS revisionId
      FROM PackItem
      JOIN Pack ON Pack.id = PackItem.packId
      WHERE Pack.slug = ?
      ORDER BY PackItem.position ASC
    `).all(packSlug) as Array<{ revisionId: string }>;
    database.close();
    return rows.map((row) => row.revisionId);
  } catch {
    return [];
  }
}

export function attemptRevisionId(attemptId: string): string | null {
  const filename = sqlitePath();
  try {
    const database = new Database(filename, { readonly: true, fileMustExist: true });
    const row = database.prepare("SELECT revisionId FROM Attempt WHERE id = ?").get(attemptId) as
      | { revisionId: string }
      | undefined;
    database.close();
    return row?.revisionId ?? null;
  } catch {
    return null;
  }
}

export function markSongAsE2EFixture(songId: string): () => void {
  const filename = sqlitePath();
  const database = new Database(filename, { fileMustExist: true });
  try {
    const changed = database.prepare(`
      UPDATE Song
      SET demo = 1
      WHERE id = ?
    `).run(songId);
    if (changed.changes !== 1) throw new Error("The E2E song could not be marked as a demonstration fixture.");
  } finally {
    database.close();
  }

  return () => {
    const cleanupDatabase = new Database(sqlitePath(), { fileMustExist: true });
    try {
      cleanupDatabase.prepare("UPDATE Song SET demo = 0 WHERE id = ?").run(songId);
    } finally {
      cleanupDatabase.close();
    }
  };
}

export async function expectSeeded(page: Page) {
  const response = await page.request.get("/api/puzzles/today");
  expect(
    response.ok(),
    "Playwright should automatically reset and seed var/test/musicue-e2e.db; run `pnpm test:e2e:prepare` to diagnose fixture setup.",
  ).toBeTruthy();
}

export async function openDaily(page: Page) {
  await page.goto("/play/today");
  await expect(page.getByRole("combobox", { name: "Name that song" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Guess the song", exact: true })).toBeVisible();
}

export async function submitGuess(page: Page, text: string) {
  const input = page.getByRole("combobox", { name: "Name that song" });
  await input.fill(text);
  const mutation = page.waitForResponse((response) =>
    /\/api\/attempts\/[^/]+\/guess$/u.test(new URL(response.url()).pathname) &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit guess" }).click();
  return mutation;
}

export async function submitSelectedGuess(page: Page, text: string) {
  const input = page.getByRole("combobox", { name: "Name that song" });
  await input.fill(text);
  const option = page.getByRole("option").filter({ hasText: text }).first();
  await expect(option).toBeVisible();
  await option.click();
  const mutation = page.waitForResponse((response) =>
    /\/api\/attempts\/[^/]+\/guess$/u.test(new URL(response.url()).pathname) &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit guess" }).click();
  return mutation;
}

export async function clickAttemptAction(
  page: Page,
  buttonName: string | RegExp,
  action: "reveal" | "hint",
) {
  const mutation = page.waitForResponse((response) =>
    new RegExp(`/api/attempts/[^/]+/${action}$`, "u").test(new URL(response.url()).pathname) &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: buttonName }).click();
  return mutation;
}

export async function expectMinimumTarget(locator: Locator, minimum = 48) {
  const box = await locator.boundingBox();
  expect(box, "Expected a visible interactive target").not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(minimum);
  expect(box!.width).toBeGreaterThanOrEqual(minimum);
}

export async function expectNoHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
}

export async function responseText(response: APIResponse) {
  return response.text();
}

export function expectNoAnswerLeak(payload: string, context: string) {
  const lower = payload.toLocaleLowerCase();
  for (const answer of DEMO_ANSWERS) {
    expect(lower, `${context} leaked demo answer “${answer}”`).not.toContain(answer.toLocaleLowerCase());
  }
  for (const artist of DEMO_ARTISTS) {
    expect(lower, `${context} leaked demo artist “${artist}”`).not.toContain(artist.toLocaleLowerCase());
  }
  for (const key of SENSITIVE_RESPONSE_KEYS) {
    expect(lower, `${context} leaked private key “${key}”`).not.toContain(key.toLocaleLowerCase());
  }
}
