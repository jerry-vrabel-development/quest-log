// Settings is a modal dialog, so anything shown on the page is behind it. What a button did has to be said inside.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const CODE = "a".repeat(43);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"])
      if (localStorage.getItem(k) === null) localStorage.setItem(k, "0");
  });
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
});

const openSettings = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
};

/** Passes only if the text is on top: toBeVisible() doesn't notice something covering it, a trial click does. */
const onTop = (page: Page, text: string) => page.getByText(text).click({ trial: true, timeout: 5000 });

test("restoring a backup and exporting an empty calendar say what happened, inside Settings", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await openSettings(page);
  await page.locator("#importFile").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ quests: [], xp: 40 })),
  });
  await onTop(page, "Backup loaded. 0 quests, 40 XP.");
  await page.locator("#icsAll").click();
  await onTop(page, "Nothing scheduled. Give a quest a date first.");

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#settings")).not.toContainText("Backup loaded");
  await expect(page.locator("#settings")).not.toContainText("Nothing scheduled");
});

test("turning reminders on from Settings says so inside Settings", async ({ page }) => {
  // Headless browsers never ask, so stand in for the permission prompt.
  await page.addInitScript(() => {
    let permission: NotificationPermission = "default";
    class FakeNotification {
      static get permission() {
        return permission;
      }
      static requestPermission() {
        permission = "granted";
        return Promise.resolve(permission);
      }
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
  });
  await openSettings(page);
  await page.locator("#notifBtn2").click();
  await onTop(page, "Reminders are on. You'll get a nudge while the app is open.");
});

test("the account label comes from the code's hash, never from the code", async ({ page }) => {
  await page.addInitScript((code) => {
    localStorage.setItem("quest-log-sync", JSON.stringify({ code }));
  }, CODE);
  await openSettings(page);
  const label = createHash("sha256").update(CODE).digest("hex").slice(0, 6);
  await expect(page.locator("#syncStatus")).toContainText(`account ${label}.`);
  await expect(page.locator("#syncStatus")).not.toContainText(CODE.slice(0, 6));
});

test("a backup can be restored with the keyboard alone", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await openSettings(page);
  const importBtn = page.getByRole("button", { name: "Import" });
  await importBtn.focus();
  await expect(importBtn).toBeFocused();
  const picker = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (
    await picker
  ).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ quests: [], xp: 40 })),
  });
  await onTop(page, "Backup loaded. 0 quests, 40 XP.");
});

test("History says how full the log is and downloads everything as a spreadsheet", async ({ page }) => {
  await page.addInitScript(() => {
    const log = [
      { t: "quest", at: Date.UTC(2026, 11, 1, 15), day: "2026-12-01", id: 1, name: "Walk", g: "Health", xp: 15 },
    ];
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], moods: [], log, days: [] }));
  });
  await openSettings(page);
  await expect(page.locator("#historyRoom")).toHaveText("Full detail: the last 12 months, 1 entry.");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download history" }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^quest-log-history-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = readFileSync(await file.path(), "utf8").split("\r\n");
  expect(lines[0]).toBe("\uFEFFDate,Time,Type,What,Area,XP,Mood,Tags,Details,Note,Via");
  expect(lines[1]).toMatch(/^2026-12-01,[^,]+,Quest,Walk,Health,15,/);
});

test("History warns before the log fills, and says what happens then", async ({ page }) => {
  await page.addInitScript(() => {
    const log = Array.from({ length: 16000 }, (_, i) => ({ t: "badge", at: i + 1, day: "2026-12-01", name: "x" }));
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], moods: [], log, days: [] }));
  });
  await openSettings(page);
  await expect(page.locator("#historyRoom")).toHaveText(
    "Full detail: the last 12 months, 16,000 entries. When the log reaches 20,000 entries, the oldest drop off. Download your history to keep them.",
  );
});

test("every button in Settings has its own name, which starts with the words on it", async ({ page }) => {
  await openSettings(page);
  const buttons = page.locator("#settings button:visible");
  const names = await buttons.evaluateAll((els) =>
    els.map((b) => ({
      shown: b.textContent.trim(),
      name: b.getAttribute("aria-label") ?? b.textContent.trim(),
    })),
  );
  const counts = new Map<string, number>();
  for (const { name } of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  expect([...counts].filter(([, n]) => n > 1).map(([name]) => name)).toEqual([]);
  for (const { shown, name } of names) expect(name.toLowerCase().startsWith(shown.toLowerCase())).toBe(true);
  await expect(page.getByRole("button", { name: "Export calendar" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Export backup" })).toHaveCount(1);
});
