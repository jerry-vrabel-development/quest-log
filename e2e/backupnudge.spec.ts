// The backup reminder: without sync, about once a month, a gentle note offers to save a backup file.
import { expect, test, type Page } from "@playwright/test";

const ymd = (d: Date) =>
  `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86_400_000));

/** Someone who has used the app since `started` days ago, with the opening screen and welcome done. */
async function user(page: Page, started: number, extra: Record<string, string> = {}) {
  const day = daysAgo(started);
  await page.addInitScript(
    ({ day, extra }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      localStorage.setItem("quest-log-splash", "0");
      localStorage.setItem("quest-log-welcome", "0");
      localStorage.setItem("news-seen", "all");
      const log = [{ t: "quest", at: Date.parse(day), day, id: 1, name: "An old win", g: "", xp: 5 }];
      localStorage.setItem("quest-log-v2", JSON.stringify({ v: 3, xp: 5, nextId: 2, quests: [], log }));
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    },
    { day, extra },
  );
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
}

const banner = (page: Page) => page.locator("#backupBanner");

test("without sync, it offers a backup, and Back up now saves one and puts it away", async ({ page }) => {
  await user(page, 40);
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await expect(banner(page)).toContainText("saved only on this device, with no backup yet");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Back up now" }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^quest-log-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(banner(page)).toBeHidden();
  await page.reload();
  await expect(page.locator("#lvl")).toBeVisible();
  await expect(banner(page)).toBeHidden();
});

test("Not now keeps it away for a week", async ({ page }) => {
  await user(page, 40);
  await page.goto("/");
  await page.getByRole("button", { name: /^Not now, remind me/ }).click();
  await expect(banner(page)).toBeHidden();
  await page.reload();
  await expect(page.locator("#lvl")).toBeVisible();
  await expect(banner(page)).toBeHidden();
  // A week on, it's back.
  await page.evaluate((d) => {
    localStorage.setItem("backup-snoozed", d);
  }, daysAgo(0));
  await page.reload();
  await expect(banner(page)).toBeVisible();
});

test("it says how long ago the last backup was", async ({ page }) => {
  await user(page, 90, { "last-backup": daysAgo(45) });
  await page.goto("/");
  await expect(banner(page)).toContainText("the last backup was 45 days ago");
});

test("a backup from Settings counts too", async ({ page }) => {
  await user(page, 40);
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export backup" }).click()]);
  await page.keyboard.press("Escape");
  await expect(banner(page)).toBeHidden();
});

test("it doesn't show for someone who started less than a month ago", async ({ page }) => {
  await user(page, 3);
  await page.goto("/");
  await expect(page.locator("#lvl")).toBeVisible();
  await expect(banner(page)).toBeHidden();
});

test("it doesn't show with sync on", async ({ page }) => {
  await user(page, 40, { "quest-log-sync": JSON.stringify({ code: "a".repeat(43), saved: true }) });
  await page.goto("/");
  await expect(page.locator("#lvl")).toBeVisible();
  await expect(banner(page)).toBeHidden();
});
