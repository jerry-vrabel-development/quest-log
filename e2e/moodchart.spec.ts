// The 14-day mood chart shows the arc of each day, not just where it ended (#16).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** Starts with these check-ins already saved: [days ago, hour, value, note]. */
async function withMoods(page: Page, checks: [ago: number, hour: number, v: number, note?: string][]) {
  await page.addInitScript((list) => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    const pad = (n: number) => String(n).padStart(2, "0");
    const moods = list.map(([ago, hour, v, note]) => {
      const d = new Date();
      d.setDate(d.getDate() - ago);
      d.setHours(hour, 5, 0, 0);
      const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return { at: d.getTime(), day, v, s: 10, note: note ?? "" };
    });
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], moods, log: [], days: [] }));
  }, checks);
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
}

const columns = (page: Page) => page.locator(".moods .col");

test("each day shows its range, a dot per check-in, and a shape for its direction", async ({ page }) => {
  await withMoods(page, [
    [4, 9, 3],
    [4, 13, 5],
    [4, 20, 6], // rose
    [3, 9, 8],
    [3, 21, 4], // fell
    [2, 9, 5],
    [2, 12, 8],
    [2, 18, 5], // ended where it started
    [1, 12, 7], // one check-in
  ]);
  const day = (ago: number) => columns(page).nth(13 - ago);
  const expectDay = async (ago: number, mark: string, earlier: number, range: boolean) => {
    await expect(day(ago).locator(`.mark.${mark}`)).toHaveCount(1);
    await expect(day(ago).locator(".mark")).toHaveCount(1);
    await expect(day(ago).locator(".dot")).toHaveCount(earlier);
    await expect(day(ago).locator(".range")).toHaveCount(range ? 1 : 0);
  };
  await expectDay(4, "rose", 2, true);
  await expectDay(3, "fell", 1, true);
  await expectDay(2, "level", 2, true);
  await expectDay(1, "single", 0, false);
  await expect(day(0).locator(".mark")).toHaveCount(0);

  // The direction is a shape, so it reads without color, and the key says what each shape means.
  const shape = (ago: number) => day(ago).locator(".mark path").getAttribute("d");
  expect(new Set([await shape(4), await shape(3), await shape(2)]).size).toBe(3);
  await expect(page.locator(".mood-key")).toContainText("Rose");
  await expect(page.locator(".mood-key")).toContainText("Fell");
});

test("tapping a day lists its check-ins with times, values and labels", async ({ page, hasTouch }) => {
  await withMoods(page, [
    [1, 9, 3, "slept badly"],
    [1, 20, 6],
  ]);
  const day = columns(page).nth(12);
  await (hasTouch ? day.tap() : day.click());
  const tip = page.locator(".chart-tip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("rose from 3 to 6");
  await expect(tip).toContainText(/9:05.* 3\/10 · Rough · slept badly/);
  await expect(tip).toContainText(/8:05.* 6\/10 · Okay/);
  // A screen reader hears the same thing.
  await expect(day).toHaveAttribute("role", "img");
  await expect(day).toHaveAttribute("aria-label", /rose from 3 to 6.*9:05.*Rough.*8:05.*Okay/);
});

test("a focused day keeps its list while the page scrolls, until it leaves the screen", async ({ page }) => {
  await withMoods(page, [
    [1, 9, 3],
    [1, 20, 6],
  ]);
  const tip = page.locator(".chart-tip");
  // Focusing a day that's off screen scrolls it into view; that scroll must not hide its list.
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await columns(page)
    .nth(11)
    .evaluate((e) => {
      e.focus({ preventScroll: true });
    });
  await page.keyboard.press("Tab");
  await expect(columns(page).nth(12)).toBeFocused();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(tip).toBeVisible();
  await page.evaluate(() => {
    scrollBy(0, 40);
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(tip).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
  await columns(page).nth(12).click();
  await expect(tip).toBeVisible();
  await page.evaluate(() => {
    scrollTo(0, document.body.scrollHeight);
  });
  await expect(tip).toBeHidden();
});

test("a list that's been closed stays closed when the mouse moves away", async ({ page }) => {
  await withMoods(page, [
    [1, 9, 3],
    [1, 20, 6],
  ]);
  const tip = page.locator(".chart-tip");
  const day = columns(page).nth(12);
  const settle = () =>
    page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await columns(page).nth(11).focus();
  await page.keyboard.press("Tab"); // the keyboard's focus is on the day, and the mouse is over it too
  await day.hover();
  await expect(tip).toBeVisible();

  await page.keyboard.press("Escape");
  await page.mouse.move(1, 1);
  await settle();
  await expect(tip).toBeHidden();

  // Scrolled off the screen: the mouse leaves the day because the page moved, not the mouse.
  await day.hover();
  await expect(tip).toBeVisible();
  await page.evaluate(() => {
    scrollTo(0, document.body.scrollHeight);
  });
  await settle();
  await day.dispatchEvent("pointerout");
  await settle();
  expect(await day.evaluate((e) => e.getBoundingClientRect().bottom)).toBeLessThan(0);
  await expect(tip).toBeHidden();
});

test("a busy day's list stays on the screen", async ({ page }) => {
  await withMoods(
    page,
    Array.from({ length: 14 }, (_, i) => [1, 6 + i, 1 + (i % 10), "a fairly long note about how that hour went"]),
  );
  const day = columns(page).nth(12);
  await day.evaluate((e) => {
    e.scrollIntoView({ block: "start" });
  });
  await day.focus();
  const tip = page.locator(".chart-tip");
  await expect(tip).toContainText("earlier");
  const box = await tip.boundingBox();
  const size = page.viewportSize();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size?.height ?? 0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(size?.width ?? 0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the chart passes axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await withMoods(page, [
      [2, 9, 3],
      [2, 20, 6],
      [1, 9, 8],
      [1, 20, 4],
    ]);
    const { violations } = await new AxeBuilder({ page }).include(".mood-wrap").include(".mood-key").analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  });
}

test("with one check-in a day, there's no key to explain", async ({ page }) => {
  await withMoods(page, [
    [2, 9, 3],
    [1, 9, 8],
  ]);
  await expect(page.locator(".mood-wrap")).toBeVisible();
  await expect(page.locator(".mood-key")).toHaveCount(0);
});

test("the XP chart's tallest bar stays inside its card, in proportion to the rest", async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    const pad = (n: number) => String(n).padStart(2, "0");
    const log = [100, 50].map((xp, ago) => {
      const d = new Date();
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - ago);
      const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return { t: "quest", at: d.getTime(), day, id: ago, name: "q", g: "Work", xp };
    });
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], log, moods: [] }));
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "Journey" }).click();
  const box = async (sel: string, n = 0) => (await page.locator(sel).nth(n).boundingBox()) ?? { y: 0, height: 0 };
  const card = await box(".bars");
  const half = await box(".bars .bar-mark", 12);
  const full = await box(".bars .bar-mark", 13);
  expect(full.y).toBeGreaterThanOrEqual(card.y);
  expect(full.height).toBeGreaterThan(60);
  expect(Math.abs(full.height - 2 * half.height)).toBeLessThan(1);
});
