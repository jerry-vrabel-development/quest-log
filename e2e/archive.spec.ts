// The yearly archive (design note 0002): months older than the 12 kept in detail are copied into one
// file per year, on the device and (with sync) sealed in the cloud. Only once every copy checks out
// does the month leave the log, kept as a rollup with its check-in XP sealed.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";

const CODE = "a".repeat(43);
const NAME = "Repaint the porch 2025";

/** What the fake server holds. */
interface Cloud {
  files: Map<string, { bytes: Buffer; at: number }>;
  deletes: string[];
  putStatus: number;
  /** The shared (readable) half of the last state uploaded, as JSON text. */
  shared?: string;
}

/**
 * A device with an old month in its log (January 2025: a quest on the 15th, a check-in on the 20th)
 * and, with `sync`, a server behind it. `archived` marks months as archived from the start.
 */
async function device(page: Page, { sync, cloud, archived }: { sync: boolean; cloud?: Cloud; archived?: string[] }) {
  await page.addInitScript(
    ({ name, code, sync: on, marked }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      localStorage.setItem("quest-log-splash", "0");
      localStorage.setItem("quest-log-welcome", "0");
      const at = Date.UTC(2025, 0, 15, 18);
      const checkin = Date.UTC(2025, 0, 20, 15);
      const log = [
        { t: "mood", at: checkin, day: "2025-01-20", v: 6, s: 10, note: "", xp: 5 },
        { t: "quest", at, day: "2025-01-15", id: 1, name, g: "Home", xp: 25 },
      ];
      const moods = [{ at: checkin, day: "2025-01-20", v: 6, s: 10, note: "" }];
      const S = {
        quests: [],
        log,
        moods,
        days: [],
        xp: 30,
        updatedAt: 2000,
        ...(marked.length ? { archived: marked } : {}),
      };
      localStorage.setItem("quest-log-v2", JSON.stringify(S));
      if (on) localStorage.setItem("quest-log-sync", JSON.stringify({ code, saved: true }));
    },
    { name: NAME, code: CODE, sync, marked: archived ?? [] },
  );
  if (cloud)
    await page.route("**/api/**", async (route: Route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const method = req.method();
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      const id = /^\/api\/media\/(.+)$/.exec(path)?.[1];
      if (path === "/api/config") return json({ vapidPublicKey: "x" });
      if (path === "/api/state" && method === "GET") return json({ state: { quests: [] }, updatedAt: 1000 });
      if (path === "/api/state") {
        const { state } = req.postDataJSON() as { state: { vault?: string } };
        cloud.shared = JSON.stringify({ ...state, vault: undefined });
        return json({ ok: true, updatedAt: 2000 });
      }
      if (path === "/api/media") {
        const items = [...cloud.files].map(([i, f]) => ({ id: i, size: f.bytes.length, at: f.at }));
        return json({ items, used: 0, quota: 1e9 });
      }
      if (id && method === "PUT") {
        if (cloud.putStatus !== 200) return json({ error: "server" }, cloud.putStatus);
        cloud.files.set(id, { bytes: req.postDataBuffer() ?? Buffer.alloc(0), at: Date.now() });
        return json({ ok: true });
      }
      if (id && method === "GET") {
        const f = cloud.files.get(id);
        return f ?
            route.fulfill({ body: f.bytes, contentType: "application/octet-stream" })
          : json({ error: "not_found" }, 404);
      }
      if (id && method === "DELETE") {
        cloud.deletes.push(id);
        cloud.files.delete(id);
        return json({ ok: true });
      }
      return json({ error: "not_found" }, 404);
    });
  await page.goto("/");
}

interface Saved {
  archived?: string[];
  log: { day: string }[];
  rollups?: Record<string, unknown>;
  checkinXp?: Record<string, number>;
}
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as Saved);
const trimmed = async (page: Page) => !(await saved(page)).log.some((e) => e.day.startsWith("2025-01"));

/** The archive file kept on this device, as text, or "" if there's none. */
const localArchive = (page: Page, year: number) =>
  page.evaluate(
    (id) =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open("quest-log-media");
        open.onsuccess = () => {
          const req = open.result.transaction("photos").objectStore("photos").get(id);
          req.onsuccess = () => {
            const v = req.result as { bytes?: ArrayBuffer } | undefined;
            resolve(v?.bytes ? new TextDecoder().decode(v.bytes) : "");
          };
        };
      }),
    `archive-${String(year)}`,
  );

test("without sync, an old month goes into the archive on the device, then leaves the log as a rollup", async ({
  page,
}) => {
  await device(page, { sync: false });
  await expect.poll(() => trimmed(page)).toBe(true);
  const S = await saved(page);
  expect(S.archived).toEqual(["2025-01"]);
  expect(Object.keys(S.rollups ?? {})).toEqual(["2025-01"]);
  expect(S.checkinXp).toEqual({ "2025-01-20": 5 });
  expect(await localArchive(page, 2025)).toContain(NAME);
  // Journey counts it as before, and Settings says where the old month went
  await page.getByRole("tab", { name: "Journey" }).click();
  await expect(page.locator(".tile", { hasText: "Quests done" })).toContainText("1");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#historyRoom")).toHaveText(
    "Full detail: the last 12 months, 0 entries. Older months are in your yearly archive on this device only. Download your history to keep a copy elsewhere.",
  );
});

test("with sync, the archive reaches the cloud sealed, and the month counts only once both copies check out", async ({
  page,
}) => {
  const cloud: Cloud = { files: new Map(), deletes: [], putStatus: 200 };
  await device(page, { sync: true, cloud });
  await expect.poll(async () => (await saved(page)).archived).toEqual(["2025-01"]);
  const sealed = cloud.files.get("archive-2025")?.bytes;
  expect(sealed?.length).toBeGreaterThan(0);
  expect(sealed?.toString("utf8")).not.toContain("Repaint"); // the server only ever sees ciphertext
  expect(await localArchive(page, 2025)).toContain(NAME);
  await expect.poll(() => trimmed(page)).toBe(true);
  // the readable half never shows which days had a check-in
  await expect.poll(() => cloud.shared?.includes("rollups") ?? false).toBe(true);
  expect(cloud.shared).not.toContain("2025-01-20");
  expect(cloud.shared).not.toContain("checkinXp");
});

test("if the cloud copy can't be saved, the month isn't marked archived, and it tries again later", async ({
  page,
}) => {
  const cloud: Cloud = { files: new Map(), deletes: [], putStatus: 500 };
  await device(page, { sync: true, cloud });
  await expect.poll(() => localArchive(page, 2025)).toContain(NAME);
  await page.waitForTimeout(500);
  expect((await saved(page)).archived ?? []).toEqual([]);
  expect(await trimmed(page)).toBe(false); // nothing leaves the log without a checked copy

  cloud.putStatus = 200;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(async () => (await saved(page)).archived).toEqual(["2025-01"]);
});

test("the moments backup never sweeps an archive away, however old", async ({ page }) => {
  const cloud: Cloud = {
    files: new Map([["archive-2024", { bytes: Buffer.from("sealed"), at: 1 }]]),
    deletes: [],
    putStatus: 200,
  };
  await device(page, { sync: true, cloud });
  await expect.poll(async () => (await saved(page)).archived).toEqual(["2025-01"]);
  await page.waitForTimeout(500);
  expect(cloud.deletes).toEqual([]);
  expect(cloud.files.has("archive-2024")).toBe(true);
});

test("turning sync on later sends the archive kept on the device to the cloud", async ({ page }) => {
  await device(page, { sync: false });
  await expect.poll(async () => (await saved(page)).archived).toEqual(["2025-01"]);

  const cloud: Cloud = { files: new Map(), deletes: [], putStatus: 200 };
  await page.evaluate((code) => {
    localStorage.setItem("quest-log-sync", JSON.stringify({ code, saved: true }));
  }, CODE);
  await device(page, { sync: true, cloud });
  await expect.poll(() => cloud.files.has("archive-2025")).toBe(true);
  expect(cloud.files.get("archive-2025")?.bytes.toString("utf8")).not.toContain("Repaint");
});

test("a month marked archived but missing from the archive is archived again before it's trimmed", async ({ page }) => {
  await device(page, { sync: false, archived: ["2025-01"] });
  await expect.poll(() => trimmed(page)).toBe(true);
  expect(await localArchive(page, 2025)).toContain(NAME);
});

/** Clicks a Settings button (by id: two are labelled "Export") and returns the downloaded file's text. */
async function downloadText(page: Page, id: string): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(id).click()]);
  return readFileSync(await file.path(), "utf8");
}

test("after trimming, the history spreadsheet and the backup still hold the old month", async ({ page, browser }) => {
  await device(page, { sync: false });
  await expect.poll(() => trimmed(page)).toBe(true);
  await page.getByRole("button", { name: "Settings" }).click();
  expect(await downloadText(page, "#historyBtn")).toContain(NAME);
  const backup = await downloadText(page, "#exportBtn");
  expect(backup).toContain('"archiveFiles"');
  expect(backup).toContain(NAME);

  // A new device without sync, restored from that backup, has the archive too.
  const other = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await other.addInitScript(() => {
    localStorage.setItem("quest-log-splash", "0");
    localStorage.setItem("quest-log-welcome", "0");
  });
  other.on("dialog", (d) => void d.accept());
  await other.goto("/");
  await other.getByRole("button", { name: "Settings" }).click();
  await other
    .locator("#importFile")
    .setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(backup) });
  await expect(other.locator("#restoreMsg")).toContainText("Backup loaded");
  await expect.poll(() => localArchive(other, 2025)).toContain(NAME);
  expect(await downloadText(other, "#historyBtn")).toContain(NAME);
});
