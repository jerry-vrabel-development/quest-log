// The year-end recap (#36): offered in Journey, opened by the user, and never by itself.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function openJourney(page: Page, now: string, { path = "/", empty = false } = {}) {
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript((isEmpty) => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    const at = (day: string) => new Date(`${day}T12:00:00`).getTime();
    let id = 1;
    const quest = (day: string, name: string, g: string, xp: number) => ({
      t: "quest",
      at: at(day),
      day,
      id: id++,
      name,
      g,
      xp,
    });
    const log = [
      quest("2026-12-16", "Ship the release", "Programming", 50),
      quest("2026-12-16", "Walk by the lake", "Health", 10),
      { t: "badge", at: at("2026-11-21"), day: "2026-11-21", name: "First Step" },
      quest("2026-11-20", "Finish a canvas", "Art", 30),
    ];
    const state = {
      quests: [],
      log,
      moods: [{ at: at("2026-11-20"), day: "2026-11-20", v: 2, s: 10, note: "a hard one" }],
      inv: [{ rar: "epic", n: "Lantern", d: "Still lit", at: at("2026-12-16") }],
      days: ["2026-11-20", "2026-12-16"],
      notes: [{ at: at("2026-11-20"), day: "2026-11-20", text: "You've come back before." }],
    };
    if (!localStorage.getItem("quest-log-v2"))
      localStorage.setItem("quest-log-v2", JSON.stringify(isEmpty ? { quests: [], log: [], moods: [] } : state));
  }, empty);
  await page.goto(path);
  await page.getByRole("tab", { name: "Journey" }).click();
}

const card = (page: Page) => page.getByRole("region", { name: "Your 2026 is ready" });
const recap = (page: Page) => page.getByRole("dialog", { name: "Your 2026" });

test("the recap waits in Journey in season, and never opens by itself", async ({ page }) => {
  await openJourney(page, "2026-12-26T10:00:00");
  await expect(card(page)).toBeVisible();
  await expect(recap(page)).toHaveCount(0);
});

for (const now of ["2026-12-25T10:00:00", "2027-02-01T10:00:00"]) {
  test(`there's no recap on ${now.slice(0, 10)}`, async ({ page }) => {
    await openJourney(page, now);
    await expect(page.locator(".summary")).toBeVisible();
    await expect(page.locator(".recap-card")).toHaveCount(0);
  });
}

test("there's no recap of a year with nothing in it", async ({ page }) => {
  await openJourney(page, "2026-12-28T10:00:00", { empty: true });
  await expect(page.locator(".summary")).toBeVisible();
  await expect(page.locator(".recap-card")).toHaveCount(0);
});

test("?recap shows the card early, to try it", async ({ page }) => {
  await openJourney(page, "2026-12-17T10:00:00", { path: "/?recap" });
  await expect(card(page)).toBeVisible();
});

test("the recap walks through the year by keyboard, in January too, and gives the focus back", async ({ page }) => {
  await openJourney(page, "2027-01-03T10:00:00");
  const open = card(page).getByRole("button", { name: "Open your 2026" });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = recap(page);
  const heading = dialog.getByRole("heading");
  const next = dialog.getByRole("button", { name: /Next|Done/ });
  await expect(heading).toHaveText("3 quests");
  await expect(dialog).toContainText("90 XP, over 2 days since Nov 20.");
  await expect(dialog).toContainText("1 of 7");
  await expect(next).toBeFocused();

  const rest: [string, string][] = [
    ["Where it went", "Art: 1 quest"],
    ["Your biggest day", "Wed, Dec 16: 2 quests"],
    ["Some of your biggest wins", "Finish a canvas"],
    ["Found along the way", "Your best loot: Lantern (epic)."],
    ["You came back", "Stopping was never the end of it."],
    ["A note from you", "You've come back before."],
  ];
  const seen = [await dialog.innerText()];
  for (const [title, text] of rest) {
    await page.keyboard.press("Enter");
    await expect(heading).toHaveText(title);
    await expect(dialog).toContainText(text);
    await expect(next).toBeFocused();
    seen.push(await dialog.innerText());
  }
  expect(seen.join(" ")).not.toMatch(/mood|a hard one/i);

  // Back to the first screen: Back goes away, and the focus moves to Next instead of getting lost.
  const back = dialog.getByRole("button", { name: "Back" });
  await back.focus();
  for (let i = 0; i < rest.length; i++) await page.keyboard.press("Enter");
  await expect(heading).toHaveText("3 quests");
  await expect(back).toBeHidden();
  await expect(next).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
});

test("Done on the last screen closes it, and it can be opened again", async ({ page }) => {
  await openJourney(page, "2026-12-28T10:00:00");
  for (let round = 0; round < 2; round++) {
    await card(page).getByRole("button").click();
    for (let i = 0; i < 6; i++) await recap(page).getByRole("button", { name: "Next" }).click();
    await recap(page).getByRole("button", { name: "Done" }).click();
    await expect(recap(page)).toHaveCount(0);
  }
});

test("it ends on a moment they kept, when there is one", async ({ page }) => {
  await openJourney(page, "2026-12-28T10:00:00");
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as { moments?: object[] };
    S.moments = [
      {
        id: "m1",
        at: 1,
        day: "2026-11-20",
        kind: "song",
        caption: "",
        title: "Our song",
        url: "https://example.com/s",
      },
    ];
    localStorage.setItem("quest-log-v2", JSON.stringify(S));
  });
  await page.reload();
  await page.getByRole("tab", { name: "Journey" }).click();
  await card(page).getByRole("button").click();
  for (let i = 0; i < 6; i++) await recap(page).getByRole("button", { name: "Next" }).click();
  await expect(recap(page).getByRole("heading")).toHaveText("A moment you kept");
  await expect(recap(page).getByRole("link", { name: /Our song/ })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`every recap screen passes axe and fits a small phone (${colorScheme})`, async ({ page }) => {
    test.slow(); // seven screens, each scanned by axe: about 27 s on iPhone's engine
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 480 });
    await openJourney(page, "2026-12-28T10:00:00");
    const cards = await new AxeBuilder({ page }).include(".recap-card").analyze();
    expect(cards.violations.map((v) => v.id)).toEqual([]);
    await card(page).getByRole("button").click();
    const dialog = recap(page);
    await expect(dialog).toHaveClass(/opened/); // at once: no shaking chest with reduced motion
    for (let i = 1; i <= 7; i++) {
      await expect(dialog).toContainText(`${String(i)} of 7`);
      const { violations } = await new AxeBuilder({ page }).include(".recap").analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
      expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
      const close = dialog.getByRole("button", { name: "Close" });
      await close.click({ trial: true }); // reachable, not covered or cut off
      await dialog.getByRole("button", { name: /Next|Done/ }).click();
    }
    await expect(dialog).toHaveCount(0);
  });
}
