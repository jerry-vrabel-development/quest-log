// The medicine log (design note 0003), part 5: the report for a doctor, made and kept on the device.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const DAY = "2026-12-21"; // a Monday; 9:00 AM
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00`).getTime();

function meds() {
  return {
    on: true,
    nextId: 3,
    list: [
      {
        id: 1,
        name: "Lisinopril",
        dose: "10 mg",
        kind: "scheduled",
        times: ["08:00"],
        repeat: "daily",
        active: true,
        since: "2026-12-19",
      },
      { id: 2, name: "Aspirin", kind: "asNeeded", active: true, since: "2026-12-01" },
    ],
    doses: [
      { at: at("2026-12-20", "08:05"), day: "2026-12-20", medId: 1, status: "taken", slot: "08:00", xp: 5 },
      { at: at("2026-12-19", "08:10"), day: "2026-12-19", medId: 1, status: "skipped", slot: "08:00" },
      { at: at("2026-12-18", "14:00"), day: "2026-12-18", medId: 2, status: "taken" },
    ],
  };
}

async function start(page: Page, on = true) {
  await page.clock.setFixedTime(new Date(`${DAY}T09:00:00`));
  await page.addInitScript(
    ({ m }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
      localStorage.setItem("news-seen", "all");
      localStorage.setItem(
        "quest-log-v2",
        JSON.stringify({
          v: 3,
          xp: 5,
          nextId: 1,
          quests: [],
          log: [],
          meds: m,
          profile: { name: "Jerry", areas: [], helps: [], at: 1 },
          moods: [
            { at: new Date("2026-12-20T10:00:00").getTime(), day: "2026-12-20", v: 6, s: 10, note: "private words" },
          ],
        }),
      );
    },
    { m: { ...meds(), on } },
  );
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
}

const dialog = (page: Page) => page.locator("#medReportDialog");
const preview = (page: Page) => page.locator("#medReportText");

async function openReport(page: Page) {
  await start(page);
  await page.getByRole("button", { name: "📄 Report for my doctor" }).click();
  await expect(dialog(page)).toBeVisible();
}

test("the report says the period, who logged it, and each medicine in words", async ({ page }) => {
  await openReport(page);
  const text = await preview(page).inputValue();
  expect(text.split("\n").slice(0, 2)).toEqual([
    "Medicine log · Nov 22 – Dec 21, 2026 (last 30 days)",
    "Logged by Jerry in Quest Log. Self-reported, not verified.",
  ]);
  expect(text).toContain("Lisinopril · 10 mg · 8:00 AM, every day");
  expect(text).toContain("Taken 1 of 3 scheduled times · 1 skipped · 1 not logged");
  expect(text).toContain("Skipped: Dec 19, 8:00 AM");
  expect(text).toContain("Not logged: Dec 21, 8:00 AM");
  expect(text).toContain("Aspirin · as needed");
  expect(text).toContain("Dec 18, 2:00 PM");
  expect(text).not.toContain("Mood");
  expect(text).not.toContain("XP");
});

test("90 days, chosen medicines and mood change the report; mood never shows notes", async ({ page }) => {
  await openReport(page);
  await dialog(page).getByLabel("Last 90 days").check();
  await expect(preview(page)).toHaveValue(/^Medicine log · Sep 23 – Dec 21, 2026 \(last 90 days\)/);
  await dialog(page).getByLabel("Aspirin").uncheck();
  await expect(preview(page)).not.toHaveValue(/Aspirin/);
  await expect(preview(page)).toHaveValue(/Lisinopril/);
  await dialog(page)
    .getByLabel(/Mood check-ins/)
    .check();
  await expect(preview(page)).toHaveValue(/Mood check-ins \(1–10\)\nDec 20: 6$/);
  await expect(preview(page)).not.toHaveValue(/private words/);
});

test("Print shows only the report, then the page goes back to normal", async ({ page }) => {
  await openReport(page);
  await page.evaluate(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => (window as unknown as { printed: number }).printed++;
  });
  await dialog(page).getByRole("button", { name: "Print or save as PDF" }).click();
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#printArea")).toBeVisible();
  await expect(page.locator("#printArea")).toContainText("Logged by Jerry in Quest Log. Self-reported, not verified.");
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator("#lvl")).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("#printArea")).toBeHidden();
  await expect(page.locator("#lvl")).toBeVisible();
});

test("Copy puts the report on the clipboard", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "clipboard permissions are Chromium-only here");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openReport(page);
  await dialog(page).getByRole("button", { name: "Copy" }).click();
  await expect(dialog(page)).toContainText("Copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await preview(page).inputValue());
});

test("nothing about the report leaves the device", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.url()} ${r.postData() ?? ""}`));
  await openReport(page);
  await dialog(page)
    .getByLabel(/Mood check-ins/)
    .check();
  await dialog(page).getByRole("button", { name: "Copy" }).click();
  expect(sent.filter((s) => /Lisinopril|Medicine log/.test(s))).toEqual([]);
});

test("the report dialog passes axe", async ({ page }) => {
  await openReport(page);
  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  expect((await new AxeBuilder({ page }).include("#medReportDialog").withTags(tags).analyze()).violations).toEqual([]);
});
