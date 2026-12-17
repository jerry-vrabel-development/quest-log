// Journey's summary of a day, week or month (#36).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** A Wednesday in a set record, so weeks and months land the same way every run. */
const NOW = new Date("2026-12-16T15:00:00");

async function openJourney(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00`).getTime();
    const quest = (day: string, name: string, g: string, xp: number) => ({
      t: "quest",
      at: at(day),
      day,
      id: 1,
      name,
      g,
      xp,
    });
    const log = [
      quest("2026-12-16", "Ship it", "Programming", 30),
      { t: "badge", at: at("2026-12-15"), day: "2026-12-15", name: "Kindling" },
      quest("2026-12-15", "Review", "Programming", 20),
      quest("2026-12-15", "Walk", "Health", 10),
      quest("2026-12-09", "Last week's one", "Home", 15),
      quest("2026-11-20", "November's one", "Art", 25),
    ];
    const moods = [
      { at: at("2026-12-15", 9), day: "2026-12-15", v: 3, s: 10 },
      { at: at("2026-12-15", 20), day: "2026-12-15", v: 6, s: 10 },
    ];
    const notes = [{ at: at("2026-12-15"), day: "2026-12-15", text: "You got through this before." }];
    const inv = [{ rar: "common", n: "Pebble", d: "Smooth", at: at("2026-12-16") }];
    const days = ["2026-11-20", "2026-12-09", "2026-12-15", "2026-12-16"];
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], log, moods, notes, inv, days }));
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
}

const summary = (page: Page) => page.getByRole("region", { name: "Summary" });

test("Journey sums up this week, and switches to a day or a month", async ({ page }) => {
  await openJourney(page);
  const box = summary(page);
  await expect(box.getByRole("radio", { name: "Week" })).toBeChecked();
  await expect(box.getByRole("status")).toHaveText("This week · Dec 14 – Dec 20");
  await expect(box).toContainText("3 quests · 60 XP");
  await expect(box).toContainText("Programming 2, Health 1");
  await expect(box).toContainText("Tue, Dec 15 · 2 quests");
  await expect(box).toContainText("Kindling");
  await expect(box).toContainText("3 to 6 out of 10, average 4.5");
  await expect(box).toContainText("You got through this before.");

  await box.getByRole("radio", { name: "Day" }).check();
  await expect(box.getByRole("status")).toHaveText("Today · Wed, Dec 16");
  await expect(box).toContainText("1 quest · 30 XP");

  await box.getByRole("radio", { name: "Month" }).check();
  await expect(box.getByRole("status")).toHaveText("This month · December 2026");
  await expect(box).toContainText("4 quests · 75 XP");
});

test("Journey sums up the year and all time, from when the record began", async ({ page }) => {
  await openJourney(page);
  const box = summary(page);
  await box.getByRole("radio", { name: "Year" }).check();
  await expect(box.getByRole("status")).toHaveText("This year · 2026, since Nov 20");
  await expect(box).toContainText("5 quests · 100 XP");
  await expect(box.getByRole("button", { name: "Earlier" })).toHaveAttribute("aria-disabled", "true");

  // All time is one period, so there's nowhere for the arrows to go.
  await box.getByRole("radio", { name: "All time" }).check();
  await expect(box.getByRole("status")).toHaveText("All time · since Nov 20, 2026");
  await expect(box).toContainText("5 quests");
  await expect(box.getByRole("button", { name: "Earlier" })).toBeHidden();
  await expect(box.getByRole("button", { name: "Later" })).toBeHidden();
  await box.getByRole("radio", { name: "Week" }).check();
  await expect(box.getByRole("button", { name: "Earlier" })).toBeVisible();
});

test("a long period keeps its lists short: top areas, and the latest notes", async ({ page }) => {
  await page.addInitScript(() => {
    const at = (n: number) => new Date(2026, 10, 1 + n, 12).getTime();
    const day = (n: number) => `2026-11-${String(1 + n).padStart(2, "0")}`;
    const log = Array.from({ length: 9 }, (_, i) => ({
      t: "quest",
      at: at(i),
      day: day(i),
      id: i,
      name: `q${String(i)}`,
      g: `Area${String(i)}`,
      xp: 5,
    }));
    const notes = Array.from({ length: 12 }, (_, i) => ({ at: at(i), day: day(i), text: `Note number ${String(i)}.` }));
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], moods: [], log, notes }));
  });
  await page.clock.setFixedTime(NOW);
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
  const box = summary(page);
  await box.getByRole("radio", { name: "Year" }).check();
  await expect(box).toContainText("Area5 1, and 3 more areas");
  await expect(box).toContainText("Note number 11.");
  await expect(box).not.toContainText("Note number 1.");
  await expect(box).toContainText("and 2 earlier notes");
});

test("arrows step back to earlier periods, stop at the first one, and work from the keyboard", async ({ page }) => {
  await openJourney(page);
  const box = summary(page);
  const title = box.getByRole("status");
  await box.getByRole("radio", { name: "Month" }).check();
  const earlier = box.getByRole("button", { name: "Earlier" });
  const later = box.getByRole("button", { name: "Later" });
  await expect(later).toHaveAttribute("aria-disabled", "true");

  await earlier.focus();
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("November 2026");
  await expect(box).toContainText("1 quest · 25 XP");
  // Nothing before November: the button says so, and keeps its place instead of dropping the focus.
  await expect(earlier).toHaveAttribute("aria-disabled", "true");
  await expect(earlier).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("November 2026");

  await later.click();
  await expect(title).toHaveText("This month · December 2026");
});

test("a quiet period says what happened, and never compares", async ({ page }) => {
  await openJourney(page);
  const box = summary(page);
  await box.getByRole("button", { name: "Earlier" }).click();
  await expect(box.getByRole("status")).toHaveText("Last week · Dec 7 – Dec 13");
  await expect(box).toContainText("1 quest · 15 XP");
  await box.getByRole("button", { name: "Earlier" }).click();
  await expect(box.getByRole("status")).toHaveText("Nov 30 – Dec 6");
  await expect(box).toContainText("Nothing in the record for this time.");
  await expect(box).not.toContainText(/less|fewer|down|only|0 quests/i);
});

test("the chosen period stays when Journey redraws", async ({ page }) => {
  await openJourney(page);
  await summary(page).getByRole("radio", { name: "Day" }).check();
  await page.getByRole("tab", { name: "Loot" }).click();
  await page.getByRole("tab", { name: "Journey" }).click();
  await expect(summary(page).getByRole("radio", { name: "Day" })).toBeChecked();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the summary passes axe and fits a narrow phone (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 320, height: 720 });
    await openJourney(page);
    const { violations } = await new AxeBuilder({ page }).include(".summary").analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
    const over = await summary(page).evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
}
