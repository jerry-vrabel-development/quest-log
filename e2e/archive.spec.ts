// The yearly archive (design note 0002): months older than the 12 kept in detail are copied into one
// file per year, on the device and (with sync) sealed in the cloud. Nothing leaves the log yet.
import { expect, test, type Page, type Route } from "@playwright/test";

const CODE = "a".repeat(43);
const NAME = "Repaint the porch 2025";

/** What the fake server holds. */
interface Cloud {
  files: Map<string, { bytes: Buffer; at: number }>;
  deletes: string[];
  putStatus: number;
}

/** A device with an old month in its log (January 2025) and, with `sync`, a server behind it. */
async function device(page: Page, { sync, cloud }: { sync: boolean; cloud?: Cloud }) {
  await page.addInitScript(
    ({ name, code, sync: on }) => {
      if (localStorage.getItem("quest-log-v2")) return;
      localStorage.setItem("quest-log-splash", "0");
      localStorage.setItem("quest-log-welcome", "0");
      const at = Date.UTC(2025, 0, 15, 18);
      const log = [{ t: "quest", at, day: "2025-01-15", id: 1, name, g: "Home", xp: 25 }];
      localStorage.setItem(
        "quest-log-v2",
        JSON.stringify({ quests: [], log, moods: [], days: [], xp: 25, updatedAt: 2000 }),
      );
      if (on) localStorage.setItem("quest-log-sync", JSON.stringify({ code, saved: true }));
    },
    { name: NAME, code: CODE, sync },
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
      if (path === "/api/state") return json({ ok: true, updatedAt: 2000 });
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

const saved = (page: Page) =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as { archived?: string[]; log: unknown[] },
  );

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

test("without sync, an old month is copied into this year's archive on the device, and the log keeps it", async ({
  page,
}) => {
  await device(page, { sync: false });
  await expect.poll(async () => (await saved(page)).archived).toEqual(["2025-01"]);
  expect(await localArchive(page, 2025)).toContain(NAME);
  expect((await saved(page)).log).toHaveLength(1); // nothing leaves the log yet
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
});

test("if the cloud copy can't be saved, the month isn't marked archived, and it tries again later", async ({
  page,
}) => {
  const cloud: Cloud = { files: new Map(), deletes: [], putStatus: 500 };
  await device(page, { sync: true, cloud });
  await expect.poll(() => localArchive(page, 2025)).toContain(NAME);
  await page.waitForTimeout(500);
  expect((await saved(page)).archived ?? []).toEqual([]);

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
