// The medicine log (design note 0003), part 3: reminders that never say what they're for.
import { expect, test, type Page } from "@playwright/test";

const DAY = "2026-12-21"; // a Monday

/** A notification permission that's already granted, recording what's shown. */
async function start(page: Page, time = "07:59") {
  await page.clock.setFixedTime(new Date(`${DAY}T${time}:00`));
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"])
      if (localStorage.getItem(k) === null) localStorage.setItem(k, "0");
    if (localStorage.getItem("news-seen") === null) localStorage.setItem("news-seen", "all");
    if (localStorage.getItem("quest-log-v2") === null)
      localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], log: [], moods: [] }));
    const shown: { title: string; body: string }[] = [];
    (window as unknown as { shown: typeof shown }).shown = shown;
    class FakeNotification {
      static permission: NotificationPermission = "granted";
      static requestPermission() {
        return Promise.resolve("granted" as NotificationPermission);
      }
      constructor(title: string, opts: NotificationOptions = {}) {
        shown.push({ title, body: opts.body ?? "" });
      }
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
  });
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await page.goto("/");
  await expect(page.locator("#lvl")).toBeVisible();
}

const saved = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as Record<string, unknown>);

async function addScheduled(page: Page, name: string, remind = true) {
  await page.getByRole("button", { name: "Settings" }).click();
  const on = page.getByRole("checkbox", { name: "Keep a medicine log" });
  if (!(await on.isChecked())) await on.check();
  await page.getByRole("button", { name: "Add medicine" }).click();
  const dlg = page.locator("#medDialog");
  await dlg.getByLabel("Name").fill(name);
  await dlg.getByRole("radio", { name: /On a schedule/ }).check();
  const box = dlg.getByRole("checkbox", { name: /Remind me at these times/ });
  await expect(box).toBeChecked(); // on by default for a schedule
  if (!remind) await box.uncheck();
  await dlg.getByLabel("Time 1").fill("08:00");
  await dlg.getByLabel("Time 2").fill("20:00");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg).toBeHidden();
}

test("a reminder keeps only its time: no name, dose or medicine id in what the server could read", async ({ page }) => {
  await start(page);
  await addScheduled(page, "Lisinopril");
  const s = await saved(page);
  const reminders = s.privateReminders as { id: string; time: string; repeat: string }[];
  expect(reminders.map((r) => [r.time, r.repeat])).toEqual([
    ["08:00", "daily"],
    ["20:00", "daily"],
  ]);
  for (const r of reminders) expect(Object.keys(r).sort()).toEqual(["id", "repeat", "time"]);
  expect(JSON.stringify(reminders)).not.toContain("Lisinopril");
});

test("reminders go away when turned off for a medicine, when it's stopped, or when the log is off", async ({
  page,
}) => {
  await start(page);
  await addScheduled(page, "Lisinopril");
  await page.getByRole("button", { name: "Stop Lisinopril" }).click();
  expect((await saved(page)).privateReminders).toEqual([]);
  await page.getByRole("button", { name: "Start Lisinopril again" }).click();
  // Back on restart (with fresh random ids, so the server can't tie them to the old ones).
  expect(((await saved(page)).privateReminders as { time: string }[]).map((r) => r.time)).toEqual(["08:00", "20:00"]);
  await page.getByRole("checkbox", { name: "Keep a medicine log" }).uncheck();
  expect((await saved(page)).privateReminders).toEqual([]);
  await page.getByRole("checkbox", { name: "Keep a medicine log" }).check();
  await page.getByRole("button", { name: "Edit Lisinopril" }).click();
  await page
    .locator("#medDialog")
    .getByRole("checkbox", { name: /Remind me at these times/ })
    .uncheck();
  await page.locator("#medDialog").getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved(page)).privateReminders).toEqual([]);
});

test("without sync, the app's own notification says only 'Quest Log reminder'", async ({ page }) => {
  await start(page);
  await addScheduled(page, "Lisinopril");
  await page.keyboard.press("Escape");
  await page.clock.setFixedTime(new Date(`${DAY}T08:00:30`));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shown: { title: string; body: string }[] }).shown))
    .toEqual([{ title: "Quest Log reminder", body: "Open Quest Log to see it." }]);
  // Once only, however often the app checks.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { shown: unknown[] }).shown.length)).toBe(1);
});

test("a medicine with reminders off never notifies", async ({ page }) => {
  await start(page);
  await addScheduled(page, "Lisinopril", false);
  await page.keyboard.press("Escape");
  await page.clock.setFixedTime(new Date(`${DAY}T08:00:30`));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { shown: unknown[] }).shown)).toEqual([]);
});
