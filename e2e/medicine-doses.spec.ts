// The medicine log (design note 0003), part 2: logging doses, with XP only for prescribed doses taken.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Monday morning, 9:00 local time: the 8:00 AM dose is due, the 8:00 PM one isn't yet.
const DAY = "2026-12-21";
const NINE = new Date(`${DAY}T09:00:00`);

const meds = {
  on: true,
  nextId: 3,
  list: [
    {
      id: 1,
      name: "Lisinopril",
      dose: "10 mg",
      kind: "scheduled",
      times: ["08:00", "20:00"],
      repeat: "daily",
      active: true,
      since: "2026-12-01",
    },
    { id: 2, name: "Aspirin", dose: "2 tablets", kind: "asNeeded", active: true, since: "2026-12-01" },
  ],
  doses: [],
};

async function start(page: Page, on = true) {
  await page.clock.setFixedTime(NINE);
  await page.addInitScript(
    ({ m }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
      localStorage.setItem("news-seen", "all");
      localStorage.setItem("quest-log-v2", JSON.stringify({ v: 3, xp: 0, nextId: 1, quests: [], log: [], meds: m }));
    },
    { m: { ...meds, on } },
  );
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await page.goto("/");
  await expect(page.locator("#lvl")).toBeVisible();
}

const due = (page: Page) => page.locator("#medDue");
const xp = (page: Page) => page.locator("#xp");
const dialog = (page: Page) => page.locator("#medLogDialog");

test("a scheduled dose shows when its time comes; Taken gives 5 XP once, and it stays logged", async ({ page }) => {
  await start(page);
  await expect(due(page)).toBeVisible();
  await expect(due(page)).toContainText("Lisinopril");
  await expect(due(page)).toContainText("10 mg · 8:00 AM");
  await expect(due(page)).not.toContainText("8:00 PM");
  await page.getByRole("button", { name: "Taken: Lisinopril, 8:00 AM" }).click();
  await expect(due(page)).toBeHidden();
  await expect(xp(page)).toContainText("5 XP");
  await expect(page.locator("#toast")).toContainText("Lisinopril taken");
  await page.reload();
  await expect(due(page)).toBeHidden();
  await expect(xp(page)).toContainText("5 XP");
});

test("Skip logs it without XP or blame, and it can still be marked taken later", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "Skip: Lisinopril, 8:00 AM" }).click();
  await expect(due(page)).toBeHidden();
  await expect(xp(page)).toContainText("0 XP");
  await page.getByRole("button", { name: "Medicine" }).click();
  const row = dialog(page).locator("li", { hasText: "8:00 AM" });
  await expect(row).toContainText("Skipped");
  await row.getByRole("button", { name: "Taken: Lisinopril, 8:00 AM" }).click();
  await expect(row).toContainText("Taken at 9:00 AM");
  await expect(xp(page)).toContainText("5 XP");
});

test("Undo removes a dose and gives back its XP; the dose is due again", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "Taken: Lisinopril, 8:00 AM" }).click();
  await expect(xp(page)).toContainText("5 XP");
  await page.getByRole("button", { name: "Medicine" }).click();
  await dialog(page).getByRole("button", { name: "Undo: Lisinopril, 8:00 AM" }).click();
  await expect(xp(page)).toContainText("0 XP");
  await page.keyboard.press("Escape");
  await expect(due(page)).toContainText("8:00 AM");
});

test("an as-needed dose earns nothing and shows when it was last taken, as a fact only", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "Medicine" }).click();
  const aspirin = dialog(page).locator(".med-item", { hasText: "Aspirin" });
  await expect(aspirin).toContainText("Not logged yet");
  await aspirin.getByRole("button", { name: "Log a dose of Aspirin" }).click();
  await expect(aspirin).toContainText("Last taken: 9:00 AM, just now");
  await page.clock.setFixedTime(new Date(`${DAY}T12:00:00`));
  await aspirin.getByRole("button", { name: "Log a dose of Aspirin" }).click();
  await expect(aspirin).toContainText("Last taken: 12:00 PM, just now");
  await expect(aspirin).toContainText("Today: 9:00 AM, 12:00 PM");
  await expect(xp(page)).toContainText("0 XP");
  await aspirin.getByRole("button", { name: "Undo the last dose of Aspirin" }).click();
  await expect(aspirin).toContainText("Last taken: 9:00 AM, 3 hours ago");
  await expect(dialog(page)).toContainText("isn't medical advice");
});

test("with the log off, there's no Medicine button and nothing is ever due", async ({ page }) => {
  await start(page, false);
  await expect(page.getByRole("button", { name: "Medicine" })).toBeHidden();
  await expect(due(page)).toBeHidden();
});

test("the due card and the Medicine dialog pass axe", async ({ page }) => {
  await start(page);
  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  expect((await new AxeBuilder({ page }).include("#medDue").withTags(tags).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: "Medicine" }).click();
  expect((await new AxeBuilder({ page }).include("#medLogDialog").withTags(tags).analyze()).violations).toEqual([]);
});
