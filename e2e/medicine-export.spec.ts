// The medicine log (design note 0003), part 6: doses in the history spreadsheet, and the backup hint.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00`).getTime();
const meds = (on: boolean) => ({
  on,
  nextId: 2,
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
  ],
  doses: [{ at: at("2026-12-20", "08:05"), day: "2026-12-20", medId: 1, status: "taken", slot: "08:00", xp: 5 }],
});

async function openSettings(page: Page, m?: ReturnType<typeof meds>) {
  await page.addInitScript(
    ({ m }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
      localStorage.setItem("news-seen", "all");
      localStorage.setItem(
        "quest-log-v2",
        JSON.stringify({ v: 3, xp: 5, nextId: 1, quests: [], log: [], moods: [], ...(m ? { meds: m } : {}) }),
      );
    },
    { m },
  );
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
}

async function download(page: Page, button: string): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).click()]);
  return readFileSync(await file.path(), "utf8");
}

test("with the log on, the spreadsheet has each dose and both hints say so", async ({ page }) => {
  await openSettings(page, meds(true));
  await expect(page.locator("#historyMedHint")).toHaveText("Medicine doses go in while the medicine log is on.");
  await expect(page.locator("#backupMedHint")).toContainText("It includes your medicine log.");
  const csv = await download(page, "Download history");
  expect(csv).toMatch(/\r\n2026-12-20,[^,]+,Medicine,Lisinopril · 10 mg,,5,,,Taken · for 8:00 AM,,\r\n/);
  const backup = await download(page, "Export backup");
  expect(JSON.parse(backup).meds.doses).toHaveLength(1);
});

test("with the log off, doses stay out of the spreadsheet, but the backup keeps them and says so", async ({ page }) => {
  await openSettings(page, meds(false));
  await expect(page.locator("#historyMedHint")).toBeHidden();
  await expect(page.locator("#backupMedHint")).toBeVisible();
  expect(await download(page, "Download history")).not.toContain("Lisinopril");
  expect(JSON.parse(await download(page, "Export backup")).meds.list[0].name).toBe("Lisinopril");
});

test("someone who never used the medicine log sees no medicine hints", async ({ page }) => {
  await openSettings(page);
  await expect(page.getByRole("button", { name: "Export backup" })).toBeVisible();
  await expect(page.locator("#backupMedHint")).toBeHidden();
  await expect(page.locator("#historyMedHint")).toBeHidden();
});
