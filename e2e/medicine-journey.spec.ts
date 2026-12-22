// The medicine log (design note 0003), part 4: Journey's medicine section and editing older doses.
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
      localStorage.setItem("quest-log-v2", JSON.stringify({ v: 3, xp: 5, nextId: 1, quests: [], log: [], meds: m }));
    },
    { m: { ...meds(), on } },
  );
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
}

const section = (page: Page) => page.locator("#medJourney");
const xp = (page: Page) => page.locator("#xp");

test("Journey sums up the last 30 days of each medicine in words", async ({ page }) => {
  await start(page);
  await expect(section(page)).toBeVisible();
  // Dec 19, 20, 21 at 8:00 have come: one taken, one skipped, one not logged.
  await expect(section(page)).toContainText("Lisinopril");
  await expect(section(page)).toContainText("Taken 1 of 3 scheduled times · 1 skipped · 1 not logged");
  await expect(section(page)).toContainText("Aspirin");
  await expect(section(page)).toContainText("Taken 1 time on 1 day");
  await expect(section(page)).toContainText("isn't medical advice");
});

test("an older dose can be changed or deleted, and XP follows exactly", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await start(page);
  await section(page)
    .getByText(/Doses in the last 30 days/)
    .click();
  // The skipped Dec 19 dose becomes taken: +5.
  await section(page).getByRole("button", { name: "Mark taken: Lisinopril, Dec 19, 8:00 AM" }).click();
  await expect(xp(page)).toContainText("10 XP");
  await expect(section(page)).toContainText("Taken 2 of 3 scheduled times · 1 not logged");
  // Deleting the Dec 20 dose gives its 5 back.
  await section(page).getByRole("button", { name: "Delete: Lisinopril, Dec 20, 8:00 AM" }).click();
  await expect(xp(page)).toContainText("5 XP");
  await expect(section(page)).toContainText("Taken 1 of 3 scheduled times · 2 not logged");
  // An as-needed dose can be deleted; it never had XP.
  await section(page).getByRole("button", { name: "Delete: Aspirin, Dec 18, 2:00 PM" }).click();
  await expect(xp(page)).toContainText("5 XP");
  await expect(section(page)).toContainText("Not taken in the last 30 days");
  await page.reload();
  await page.getByRole("tab", { name: "Journey" }).click();
  await expect(section(page)).toContainText("Taken 1 of 3 scheduled times · 2 not logged");
});

test("a dose's XP shows in the XP-per-day chart", async ({ page }) => {
  await start(page);
  await expect(page.locator('.chart.bars .col[data-tip*="Dec 20"]')).toHaveAttribute("data-tip", /: 5 XP, 0 quests/);
});

test("with the log off, Journey has no medicine section", async ({ page }) => {
  await start(page, false);
  await expect(page.locator("#lvl")).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

test("the medicine section passes axe, opened", async ({ page }) => {
  await start(page);
  await section(page)
    .getByText(/Doses in the last 30 days/)
    .click();
  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  expect((await new AxeBuilder({ page }).include("#medJourney").withTags(tags).analyze()).violations).toEqual([]);
});
