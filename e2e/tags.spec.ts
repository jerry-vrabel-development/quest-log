// Tags on check-ins (#19): picked in the Log, changed in the mood editor, managed in Settings.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Math.random = () => 0.5;
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
  });
  await page.goto("/");
});

const log = (page: Page) => page.locator("#logDialog");
const tag = (scope: ReturnType<Page["locator"]>, name: string) =>
  scope.getByRole("group", { name: /Tags/ }).getByRole("button", { name, exact: true });

async function openLog(page: Page, mood = "6 out of 10, Okay") {
  await page.getByRole("button", { name: "📝 Log", exact: true }).click();
  await log(page).getByRole("button", { name: mood }).click();
}
async function save(page: Page) {
  await log(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(log(page)).toBeHidden();
}
/** Closes the loot chest, which opens a moment after the first check-in for its badge. */
async function dismiss(page: Page) {
  const chest = page.locator(".chest-overlay");
  try {
    await chest.waitFor({ timeout: 1500 });
  } catch {
    return; // no chest this time
  }
  await chest.getByRole("button", { name: "Collect" }).click();
  await expect(chest).toHaveCount(0);
}

test("the first time, the Log offers starter tags; picked and new tags are saved with the check-in", async ({
  page,
}) => {
  await openLog(page);
  const slept = tag(log(page), "slept well");
  await expect(slept).toHaveAttribute("aria-pressed", "false");
  await slept.click();
  // Picked is said in words and a mark, not color alone.
  await expect(slept).toHaveAttribute("aria-pressed", "true");
  await expect(slept).toContainText("✓");
  await log(page).getByLabel("Add a tag").fill("Walked Bash");
  await page.keyboard.press("Enter"); // adds the tag, doesn't save the check-in
  await expect(log(page)).toBeVisible();
  await expect(tag(log(page), "Walked Bash")).toHaveAttribute("aria-pressed", "true");
  await save(page);
  await dismiss(page);

  await page.getByRole("tab", { name: "Journey" }).click();
  await expect(page.locator(".log")).toContainText("Tags: slept well, Walked Bash");

  // Next time: your own tags, most used first, and the starters are gone.
  await openLog(page);
  await expect(tag(log(page), "slept well")).toBeVisible();
  await expect(tag(log(page), "Walked Bash")).toHaveAttribute("aria-pressed", "false");
  await expect(tag(log(page), "outside")).toHaveCount(0);
});

test("tags can be changed in the mood editor", async ({ page }) => {
  await openLog(page);
  await tag(log(page), "pain").click();
  await save(page);
  await dismiss(page);
  await page.getByRole("tab", { name: "Journey" }).click();
  await page
    .getByRole("button", { name: /Edit mood check-in/ })
    .first()
    .click();
  const editor = page.locator("#moodEdit");
  await expect(tag(editor, "pain")).toHaveAttribute("aria-pressed", "true");
  await tag(editor, "pain").click();
  await editor.getByLabel("Add a tag").fill("back");
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".log")).toContainText("Tags: back");
  await expect(page.locator(".log")).not.toContainText("pain");
});

test("Settings renames and removes a tag on every check-in", async ({ page }) => {
  for (const t of ["pain", "pain", "alone"]) {
    await openLog(page);
    await log(page).getByLabel("Add a tag").fill(t); // typed, since the starters go once you have your own
    await page.keyboard.press("Enter");
    await save(page);
    await dismiss(page);
  }
  await page.getByRole("button", { name: "Settings" }).click();
  const tags = page.locator("#tagsBox");
  await expect(tags).toContainText("pain · 2");
  page.once("dialog", (d) => d.accept("back pain"));
  await tags.getByRole("button", { name: "Rename pain" }).click();
  await expect(tags).toContainText("back pain · 2");
  await expect(page.locator("#tagsMsg")).toContainText("Renamed on 2 check-ins");
  page.once("dialog", (d) => d.accept());
  await tags.getByRole("button", { name: "Remove alone" }).click();
  await expect(tags).not.toContainText("alone");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Journey" }).click();
  await expect(page.locator(".log")).toContainText("Tags: back pain");
  await expect(page.locator(".log")).not.toContainText("alone");
});

test("Settings says there are no tags yet, and Cancel leaves a tag alone", async ({ page }) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#tagsBox")).toContainText("No tags yet");
  await page.keyboard.press("Escape");
  await openLog(page);
  await tag(log(page), "alone").click();
  await save(page);
  await dismiss(page);
  await page.getByRole("button", { name: "Settings" }).click();
  page.once("dialog", (d) => d.dismiss());
  await page.locator("#tagsBox").getByRole("button", { name: "Remove alone" }).click();
  await expect(page.locator("#tagsBox")).toContainText("alone · 1");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the Log's tags pass axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await openLog(page);
    await tag(log(page), "outside").click();
    const { violations } = await new AxeBuilder({ page }).include("#logDialog").analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  });
}
