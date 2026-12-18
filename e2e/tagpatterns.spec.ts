// Journey's "Tags and mood" (#19 part 2): which tags come up on harder and better check-ins.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** Starts with these check-ins saved, one a day going back: [value, tags]. */
async function withCheckins(page: Page, list: [v: number, tags: string[]][]) {
  await page.addInitScript((checks) => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    const pad = (n: number) => String(n).padStart(2, "0");
    const moods = checks.map(([v, tags], i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(9, 0, 0, 0);
      const day = `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return { at: d.getTime(), day, v, s: 10, note: "", ...(tags.length ? { tags } : {}) };
    });
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], moods, log: [], days: [] }));
  }, list);
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
}

const section = (page: Page) => page.getByRole("region", { name: "Tags and mood" });
const sideList = (page: Page, title: string) =>
  section(page)
    .locator(".tag-side")
    .filter({ has: page.getByRole("heading", { name: title }) });

const harder: [number, string[]][] = [
  [3, ["pain", "alone"]],
  [2, ["pain", "alone"]],
  [4, ["pain", "alone", "slept badly"]],
  [3, ["pain"]],
];
const better: [number, string[]][] = [
  [8, ["outside", "with people"]],
  [7, ["outside", "with people"]],
  [9, ["outside", "with people"]],
];

test("shows which tags come up on harder and better check-ins, in words, without claiming a cause", async ({
  page,
}) => {
  await withCheckins(page, [...harder, ...better, [5, ["pain"]], [6, ["pain"]]]);
  await expect(section(page)).toContainText("They show what went together, not what caused what.");

  const low = sideList(page, "When you checked in at 4 or below");
  await expect(low.getByRole("listitem")).toHaveText(["pain4 times", "alone3 times"]);
  // "slept badly" came up once: not enough to show.
  await expect(low).not.toContainText("slept badly");

  const high = sideList(page, "When you checked in at 7 or above");
  await expect(high.getByRole("listitem")).toHaveText(["outside3 times", "with people3 times"]);
});

test("says what it's waiting for until a tag has come up 3 times", async ({ page }) => {
  await withCheckins(page, [
    [3, ["pain"]],
    [8, ["outside"]],
  ]);
  await expect(section(page)).toContainText("Once a tag comes up 3 times");
  await expect(section(page).getByRole("list")).toHaveCount(0);
});

test("stays away until a tag has been used", async ({ page }) => {
  await withCheckins(page, [
    [3, []],
    [8, []],
  ]);
  await expect(page.getByRole("heading", { name: "Mood · last 14 days" })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

for (const scheme of ["light", "dark"] as const) {
  test(`the section passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await withCheckins(page, [...harder, ...better]);
    await expect(section(page)).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include(".tag-patterns").analyze();
    expect(violations).toEqual([]);
  });
}
