// Settings is a modal dialog, so anything shown on the page is behind it. What a button did has to be said inside.
import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const CODE = "a".repeat(43);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"])
      if (localStorage.getItem(k) === null) localStorage.setItem(k, "0");
  });
  await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
});

const openSettings = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
};

/** Passes only if the text is on top: toBeVisible() doesn't notice something covering it, a trial click does. */
const onTop = (page: Page, text: string) => page.getByText(text).click({ trial: true, timeout: 5000 });

test("restoring a backup and exporting an empty calendar say what happened, inside Settings", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await openSettings(page);
  await page.locator("#importFile").setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ quests: [], xp: 40 })),
  });
  await onTop(page, "Backup loaded. 0 quests, 40 XP.");
  await page.locator("#icsAll").click();
  await onTop(page, "Nothing scheduled. Give a quest a date first.");

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#settings")).not.toContainText("Backup loaded");
  await expect(page.locator("#settings")).not.toContainText("Nothing scheduled");
});

test("turning reminders on from Settings says so inside Settings", async ({ page }) => {
  // Headless browsers never ask, so stand in for the permission prompt.
  await page.addInitScript(() => {
    let permission: NotificationPermission = "default";
    class FakeNotification {
      static get permission() {
        return permission;
      }
      static requestPermission() {
        permission = "granted";
        return Promise.resolve(permission);
      }
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
  });
  await openSettings(page);
  await page.locator("#notifBtn2").click();
  await onTop(page, "Reminders are on. You'll get a nudge while the app is open.");
});

test("the account label comes from the code's hash, never from the code", async ({ page }) => {
  await page.addInitScript((code) => {
    localStorage.setItem("quest-log-sync", JSON.stringify({ code }));
  }, CODE);
  await openSettings(page);
  const label = createHash("sha256").update(CODE).digest("hex").slice(0, 6);
  await expect(page.locator("#syncStatus")).toContainText(`account ${label}.`);
  await expect(page.locator("#syncStatus")).not.toContainText(CODE.slice(0, 6));
});

test("a backup can be restored with the keyboard alone", async ({ page }) => {
  page.on("dialog", (d) => void d.accept());
  await openSettings(page);
  const importBtn = page.getByRole("button", { name: "Import" });
  await importBtn.focus();
  await expect(importBtn).toBeFocused();
  const picker = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (
    await picker
  ).setFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ quests: [], xp: 40 })),
  });
  await onTop(page, "Backup loaded. 0 quests, 40 XP.");
});
