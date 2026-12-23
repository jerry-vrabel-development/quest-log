// The medicine log (design note 0003), part 1: off by default, and a list of medicines in Settings.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { turnOnMeds } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"])
      if (localStorage.getItem(k) === null) localStorage.setItem(k, "0");
  });
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
});

const openSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#settings")).toBeVisible();
};
const medOn = (page: Page) => page.getByRole("checkbox", { name: "Keep a medicine log" });
const dialog = (page: Page) => page.locator("#medDialog");

async function addMedicine(
  page: Page,
  { name, dose = "", times = [], repeat }: { name: string; dose?: string; times?: string[]; repeat?: string },
) {
  await page.getByRole("button", { name: "Add medicine" }).click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  await dlg.getByLabel("Name").fill(name);
  if (dose) await dlg.getByLabel(/^Dose/).fill(dose);
  if (times.length) {
    await dlg.getByRole("radio", { name: /On a schedule/ }).check();
    for (const [i, t] of times.entries()) await dlg.getByLabel(`Time ${String(i + 1)}`).fill(t);
    if (repeat) await dlg.getByLabel("How often").selectOption({ label: repeat });
  }
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg).toBeHidden();
}

test("it's off until you turn it on, and says what it is", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  await expect(medOn(page)).not.toBeChecked();
  await expect(page.locator("#medBox")).toContainText("Sealed like your check-ins");
  await expect(page.locator("#medBox")).toContainText("It isn't medical advice");
  await expect(page.getByRole("button", { name: "Add medicine" })).toBeHidden();
});

test("medicines can be added, edited, stopped and started again, and stay after a reload", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  await turnOnMeds(page);
  await addMedicine(page, { name: "Lisinopril", dose: "10 mg", times: ["20:00", "08:00"] });
  await addMedicine(page, { name: "Aspirin", dose: "2 tablets" });
  const items = page.locator("#medItems li");
  await expect(items).toHaveText([
    /Lisinopril.*10 mg · 8:00 AM and 8:00 PM, every day/,
    /Aspirin.*2 tablets · as needed/,
  ]);

  await page.getByRole("button", { name: "Edit Lisinopril" }).click();
  await expect(dialog(page).getByLabel("Name")).toHaveValue("Lisinopril");
  await expect(dialog(page).getByLabel("Time 1")).toHaveValue("08:00");
  await dialog(page).getByLabel(/^Dose/).fill("20 mg");
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(items.first()).toContainText("20 mg");

  await page.getByRole("button", { name: "Stop Aspirin" }).click();
  await expect(items.nth(1)).toContainText("stopped");
  await page.reload();
  await openSettings(page);
  await expect(medOn(page)).toBeChecked();
  await expect(items.first()).toContainText("Lisinopril");
  await expect(items.nth(1)).toContainText("stopped");
  await page.getByRole("button", { name: "Start Aspirin again" }).click();
  await expect(items.nth(1)).not.toContainText("stopped");
});

test("the form says what's missing, and Cancel saves nothing", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  await turnOnMeds(page);
  await page.getByRole("button", { name: "Add medicine" }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Give it a name.");
  await dlg.getByLabel("Name").fill("Metformin");
  await dlg.getByRole("radio", { name: /On a schedule/ }).check();
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Add at least one time for a scheduled medicine.");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator("#medItems li")).toHaveCount(0);
});

test("turning it off hides the list and keeps it; Delete removes it for good", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await page.goto("/");
  await openSettings(page);
  await turnOnMeds(page);
  await addMedicine(page, { name: "Aspirin" });
  await medOn(page).uncheck();
  await expect(page.locator("#medItems")).toBeHidden();
  await turnOnMeds(page);
  await expect(page.locator("#medItems li")).toHaveText([/Aspirin/]);

  await page.getByRole("button", { name: "Delete medicine data" }).click();
  await expect(medOn(page)).not.toBeChecked();
  await expect(page.locator("#medMsg")).toHaveText("Medicine data deleted.");
  await page.reload();
  await openSettings(page);
  await turnOnMeds(page);
  await expect(page.locator("#medItems li")).toHaveCount(0);
});

test("the medicine section and form pass axe", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  await turnOnMeds(page);
  await addMedicine(page, { name: "Aspirin" });
  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  expect((await new AxeBuilder({ page }).include("#medBox").withTags(tags).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: "Add medicine" }).click();
  await dialog(page)
    .getByRole("radio", { name: /On a schedule/ })
    .check();
  expect((await new AxeBuilder({ page }).include("#medDialog").withTags(tags).analyze()).violations).toEqual([]);
});

test("turning it on asks first, says what's kept and where, and Cancel keeps it off", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  await medOn(page).click();
  const ask = page.locator("#medConsent");
  await expect(ask.getByRole("heading", { name: "Keep a medicine log?" })).toBeVisible();
  await expect(ask).toContainText("the medicines you add and the doses you log");
  await expect(ask).toContainText("encrypted on this device before they leave it");
  await expect(ask).toContainText("Reminders reach the server as times only");
  await expect(ask).toContainText("never shared or sold");
  await expect(ask).toContainText("It isn't medical advice");
  await expect(ask.getByRole("link", { name: "How Quest Log handles health data" })).toHaveAttribute(
    "href",
    "privacy.html",
  );
  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  expect((await new AxeBuilder({ page }).include("#medConsent").withTags(tags).analyze()).violations).toEqual([]);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  await expect(medOn(page)).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Add medicine" })).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}").meds)).toBeUndefined();
  // Escape is the same as Cancel.
  await medOn(page).click();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(medOn(page)).not.toBeChecked();
  await expect(page.locator("#settings")).toBeVisible();
  // Turn on agrees; turning it off again never asks.
  await turnOnMeds(page);
  await expect(page.getByRole("button", { name: "Add medicine" })).toBeVisible();
  await medOn(page).uncheck();
  await expect(ask).toBeHidden();
  await expect(medOn(page)).not.toBeChecked();
});
