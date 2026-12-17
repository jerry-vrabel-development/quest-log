// Sync tells the truth: it never says "synced" when the server didn't take the upload.
import { expect, test, type Page } from "@playwright/test";

/** A device with sync on and changes the server hasn't got; the server answers uploads as `put` says. */
async function unsynced(page: Page, put: () => { status: number; json: object }, note = "") {
  await page.addInitScript((text) => {
    localStorage.setItem("quest-log-splash", "0");
    localStorage.setItem("quest-log-welcome", "0");
    localStorage.setItem("quest-log-sync", JSON.stringify({ code: "a".repeat(43), saved: true }));
    if (localStorage.getItem("quest-log-v2")) return;
    const notes = text ? [{ at: 1, day: "2026-12-01", text }] : [];
    localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], log: [], moods: [], notes, updatedAt: 2000 }));
  }, note);
  let uploads = 0;
  await page.route("**/api/**", (r) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/config") return r.fulfill({ json: { vapidPublicKey: "x" } });
    if (path === "/api/media") return r.fulfill({ json: { items: [], used: 0, quota: 1 } });
    if (req.method() === "GET") return r.fulfill({ json: { state: { quests: [] }, updatedAt: 1000 } }); // older
    uploads++;
    return r.fulfill(put());
  });
  await page.goto("/");
  await expect.poll(() => uploads).toBeGreaterThan(0);
}

test("when the server fails, sync says so instead of saying synced", async ({ page }) => {
  await unsynced(page, () => ({ status: 500, json: { error: "server" } }));
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#syncStatus")).toContainText("error");
  await expect(page.locator("#syncStatus")).not.toContainText("synced");
});

test("a record too big to sync says what that means, and recovers once it fits", async ({ page }) => {
  let status = 413;
  await unsynced(page, () => ({ status, json: status === 413 ? { error: "too_large" } : { ok: true } }));
  // Settings is closed, so a toast says it.
  await expect(page.locator(".toast", { hasText: "Sync is paused" })).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#syncStatus")).toContainText("too big to sync");
  const room = page.locator("#syncRoom");
  await expect(room).toContainText("safe on this device");
  await expect(room).toContainText("Export");

  status = 200;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#syncStatus")).toContainText("synced");
  await expect(room).toBeHidden();
});

test("it warns before the room runs out", async ({ page }) => {
  // Sealing turns three bytes into four, so this takes about 1.6 of the 1.8 MB.
  await unsynced(page, () => ({ status: 200, json: { ok: true } }), "x".repeat(1_200_000));
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#syncStatus")).toContainText("synced");
  await expect(page.locator("#syncRoom")).toContainText(/8\d% of the room for sync is used/);
});
