// Cloud backup of moment files: encrypted on the device, restored on another device, removed on delete.
// The e2e server is static, so a small in-test fake stands in for the Worker's /api routes.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { logMood } from "./helpers";

/** A tiny 80×60 test photo. */
const PHOTO = fileURLToPath(new URL("fixtures/lake.png", import.meta.url));
const GIF = fileURLToPath(new URL("fixtures/mood.gif", import.meta.url));
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** What the fake server holds: the synced state and the uploaded files, as the Worker would. */
interface Cloud {
  state: { state: unknown; updatedAt: number } | null;
  files: Map<string, { bytes: Buffer; at: number }>;
  auth: Set<string>;
}
const newCloud = (): Cloud => ({ state: null, files: new Map(), auth: new Set() });

async function serve(page: Page, cloud: Cloud) {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const auth = await req.headerValue("authorization");
    if (auth) cloud.auth.add(auth);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const media = /^\/api\/media\/(.+)$/.exec(path)?.[1];
    if (path === "/api/config") return json({ vapidPublicKey: "x" });
    if (path === "/api/state" && method === "GET")
      return cloud.state ? json({ ...cloud.state, tz: "America/Chicago" }) : json({ error: "no_account" }, 404);
    if (path === "/api/state" && method === "PUT") {
      const body = req.postDataJSON() as { state: unknown; updatedAt: number; create?: boolean };
      if (!cloud.state && !body.create) return json({ error: "no_account" }, 404);
      cloud.state = { state: body.state, updatedAt: body.updatedAt };
      return json({ ok: true, updatedAt: body.updatedAt });
    }
    if (path === "/api/media" && method === "GET") {
      const items = [...cloud.files].map(([id, f]) => ({ id, size: f.bytes.length, at: f.at }));
      return json({ items, used: items.reduce((n, i) => n + i.size, 0), quota: 2 * 1024 ** 3 });
    }
    if (media && method === "PUT") {
      if (!cloud.state) return json({ error: "no_account" }, 404);
      const bytes = req.postDataBuffer() ?? Buffer.alloc(0);
      cloud.files.set(media, { bytes, at: Date.now() });
      return json({ ok: true, size: bytes.length });
    }
    if (media && method === "GET") {
      const f = cloud.files.get(media);
      return f ?
          route.fulfill({ status: 200, body: f.bytes, contentType: "application/octet-stream" })
        : json({ error: "not_found" }, 404);
    }
    if (path === "/api/account" && method === "DELETE") {
      const files = cloud.files.size;
      cloud.state = null;
      cloud.files.clear();
      return json({ ok: true, files });
    }
    if (media && method === "DELETE") {
      cloud.files.delete(media);
      return json({ ok: true });
    }
    return json({ error: "not_found" }, 404);
  });
}

const opened: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(opened.splice(0).map((c) => c.close()));
});

/** A fresh device (its own storage), talking to `cloud`. `prompt` answers the "paste your code" box. */
async function device(browser: Browser, cloud: Cloud, prompt = "") {
  const context = await browser.newContext({ serviceWorkers: "block" });
  opened.push(context);
  const page = await context.newPage();
  await page.addInitScript(() => {
    Math.random = () => 0.5;
    if (localStorage.getItem("quest-log-splash") === null) localStorage.setItem("quest-log-splash", "0");
    if (localStorage.getItem("quest-log-welcome") === null) localStorage.setItem("quest-log-welcome", "0");
  });
  page.on("dialog", (d) => d.accept(prompt));
  await serve(page, cloud);
  await page.goto("/");
  return page;
}

async function turnOnSync(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Turn on sync" }).click();
  await expect(page.locator("#syncStatus")).toContainText("synced");
  await page.keyboard.press("Escape");
}

async function addPhoto(page: Page, caption: string) {
  await page.getByRole("tab", { name: "Journey" }).click();
  await page.getByRole("button", { name: "Add a moment" }).click();
  const dlg = page.locator("#momentDialog");
  await dlg.getByLabel("Photo", { exact: true }).setInputFiles(PHOTO);
  await expect(dlg.locator("#momentPreview")).toBeVisible();
  await dlg.getByLabel("Caption").fill(caption);
  await dlg.getByRole("button", { name: "Save moment" }).click();
  await expect(dlg).toBeHidden();
}

/** The sealed private part of the state on the server, or "" if none yet. */
const sealedPart = (cloud: Cloud) => (cloud.state?.state as { vault?: string } | undefined)?.vault ?? "";

/** Waits until the server has this device's latest save (sync waits a moment after the last change). */
const uploaded = (page: Page, cloud: Cloud) =>
  expect
    .poll(async () => {
      const savedAt = await page.evaluate(
        () => (JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as { updatedAt?: number }).updatedAt,
      );
      return cloud.state?.updatedAt === savedAt && sealedPart(cloud) !== "";
    })
    .toBe(true);

const syncCode = (page: Page) =>
  page.evaluate(() => (JSON.parse(localStorage.getItem("quest-log-sync") ?? "{}") as { code?: string }).code ?? "");

test("with sync on, a moment's file is encrypted on the device before it's backed up", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  const [stored] = [...cloud.files.values()];
  expect(stored.bytes[0]).toBe(1); // vault format version
  expect(stored.bytes.includes(PNG_MAGIC)).toBe(false); // not a readable PNG
  expect(stored.bytes.includes(Buffer.from("image/png"))).toBe(false); // not even its type
  expect(cloud.auth).toEqual(new Set([`Bearer ${await syncCode(phone)}`]));
  await phone.getByRole("button", { name: "Settings" }).click();
  await expect(phone.locator("#backupStatus")).toContainText("Moments backup: 1 file");
  await expect(phone.locator("#backupStatus")).toContainText("Encrypted on this device before upload.");
});

test("a second device linked with the code gets the moment, file and all", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await expect.poll(() => sealedPart(cloud)).not.toBe("");
  const sealedBefore = sealedPart(cloud);
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  // Let the state with the new moment reach the cloud too (sealed, so wait for the sealed part to change).
  await expect.poll(() => sealedPart(cloud)).not.toBe(sealedBefore);

  const laptop = await device(browser, cloud, await syncCode(phone));
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("synced");
  await laptop.keyboard.press("Escape");
  await laptop.getByRole("tab", { name: "Journey" }).click();
  const img = laptop.locator(".moments img");
  await expect(img).toHaveAttribute("alt", "Bash at the lake");
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(80);
});

test("deleting a moment removes its file from the backup", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  await phone.getByRole("button", { name: /Delete moment from/ }).click();
  await expect.poll(() => cloud.files.size).toBe(0);
});

test("without sync, nothing leaves the device", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await addPhoto(phone, "Bash at the lake");
  await phone.waitForTimeout(500);
  expect(cloud.files.size).toBe(0);
  expect(cloud.state).toBeNull();
});

test("a check-in's picture is backed up encrypted, and removed when the check-in is deleted", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await logMood(phone, "5 out of 10, Meh", { picture: GIF });
  await expect.poll(() => cloud.files.size).toBe(1);
  const [stored] = [...cloud.files.values()];
  expect(stored.bytes.includes(Buffer.from("GIF89a"))).toBe(false); // not a readable GIF
  await phone.getByRole("button", { name: "Collect" }).click();
  await phone.getByRole("tab", { name: "Journey" }).click();
  await phone.getByRole("button", { name: /Edit mood check-in at/ }).click();
  const del = phone.locator("#moodEdit").getByRole("button", { name: "Delete" });
  await del.click();
  await del.click();
  await expect.poll(() => cloud.files.size).toBe(0);
});

test("check-ins, notes and moments reach the server sealed, and a linked device opens them", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await logMood(phone, "3 out of 10, Rough", { note: "slept on the beach", sleep: "about 6 hours" });
  await phone.getByRole("button", { name: "Collect" }).click();
  await addPhoto(phone, "Bash at the lake");
  await uploaded(phone, cloud);
  const onServer = JSON.stringify(cloud.state);
  for (const secret of ["slept on the beach", "about 6 hours", "Bash at the lake"])
    expect(onServer).not.toContain(secret);
  expect(onServer).toContain('"moods":[]');
  expect(onServer).toContain("Check off this quest"); // quests stay readable for reminders and Claude

  const laptop = await device(browser, cloud, await syncCode(phone));
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("synced");
  await laptop.keyboard.press("Escape");
  await laptop.getByRole("tab", { name: "Journey" }).click();
  await expect(laptop.locator(".log")).toContainText("Mood 3/10 · Rough · Sleep: about 6 hours · slept on the beach");
  await expect(laptop.locator(".moments")).toContainText("Bash at the lake");
});

test("the medicine log reaches the server sealed, even whether it's on, and a linked device opens it", async ({
  browser,
}) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await phone.getByRole("button", { name: "Settings" }).click();
  await phone.getByRole("checkbox", { name: "Keep a medicine log" }).check();
  await phone.getByRole("button", { name: "Add medicine" }).click();
  const dlg = phone.locator("#medDialog");
  await dlg.getByLabel("Name").fill("Lisinopril");
  await dlg.getByLabel(/^Dose/).fill("10 mg");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await phone.keyboard.press("Escape");
  await uploaded(phone, cloud);
  const onServer = JSON.stringify(cloud.state);
  for (const secret of ["Lisinopril", "10 mg", "meds", "asNeeded"]) expect(onServer).not.toContain(secret);

  const laptop = await device(browser, cloud, await syncCode(phone));
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("synced");
  await expect(laptop.getByRole("checkbox", { name: "Keep a medicine log" })).toBeChecked();
  await expect(laptop.locator("#medItems li")).toHaveText([/Lisinopril.*10 mg · as needed/]);
});

test("medicine reminders reach the server as times only, never the medicine", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await phone.getByRole("button", { name: "Settings" }).click();
  await phone.getByRole("checkbox", { name: "Keep a medicine log" }).check();
  await phone.getByRole("button", { name: "Add medicine" }).click();
  const dlg = phone.locator("#medDialog");
  await dlg.getByLabel("Name").fill("Lisinopril");
  await dlg.getByLabel(/^Dose/).fill("10 mg");
  await dlg.getByRole("radio", { name: /On a schedule/ }).check();
  await dlg.getByLabel("Time 1").fill("08:00");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await phone.keyboard.press("Escape");
  await uploaded(phone, cloud);
  const { state } = cloud.state as unknown as { state: { privateReminders?: { time: string; repeat: string }[] } };
  expect(state.privateReminders?.map((r) => [r.time, r.repeat])).toEqual([["08:00", "daily"]]);
  const onServer = JSON.stringify(cloud.state);
  for (const secret of ["Lisinopril", "10 mg", "reminderIds", "1@08:00"]) expect(onServer).not.toContain(secret);
});

test("Delete my data removes everything from the server, turns sync off, and keeps it all on the device", async ({
  browser,
}) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  await phone.getByRole("button", { name: "Settings" }).click();
  const del = phone.getByRole("button", { name: "Delete my data from the server" });
  await del.click();
  await expect(phone.locator("#syncDelete")).toHaveText("Tap again: delete everything on the server");
  expect(cloud.state).not.toBeNull(); // one tap does nothing
  await phone.locator("#syncDelete").click();
  await expect.poll(() => cloud.state).toBeNull();
  expect(cloud.files.size).toBe(0);
  await expect(phone.getByRole("button", { name: "Turn on sync" })).toBeVisible();
  await expect(phone.locator("#syncMsg")).toContainText("Everything is still here on this device.");
  await phone.keyboard.press("Escape");
  await phone.getByRole("tab", { name: "Journey" }).click();
  await expect(phone.locator(".moments")).toContainText("Bash at the lake");
});

/** A phone and a laptop on the same account, with one photo on both. */
async function twoDevices(browser: Browser, cloud: Cloud) {
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  await uploaded(phone, cloud);
  const code = await syncCode(phone);
  const laptop = await device(browser, cloud, code);
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#backupStatus")).toContainText("1 file");
  await laptop.keyboard.press("Escape");
  await laptop.getByRole("tab", { name: "Journey" }).click();
  await expect(laptop.locator(".moments")).toContainText("Bash at the lake");
  return { phone, laptop, code };
}

async function deleteFromServer(page: Page, cloud: Cloud) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator("#syncDelete").click();
  await page.locator("#syncDelete").click();
  await expect.poll(() => cloud.state).toBeNull();
}

test("deleted means deleted: another linked device stops syncing and never puts the data back", async ({ browser }) => {
  const cloud = newCloud();
  const { phone, laptop, code } = await twoDevices(browser, cloud);
  await deleteFromServer(phone, cloud);

  await laptop.reload(); // the laptop is opened again later
  await expect(laptop.locator("#toast")).toContainText("Sync is off");
  await laptop.getByLabel("Complete Check off this quest").click(); // a change that would normally sync
  await laptop.getByRole("button", { name: "Collect" }).click();
  await laptop.waitForTimeout(2500); // longer than the 1.2 s sync debounce
  expect(cloud.state).toBeNull();
  expect(cloud.files.size).toBe(0);

  // The laptop keeps its own copy, and Settings says why sync stopped.
  await laptop.getByRole("tab", { name: "Journey" }).click();
  await expect(laptop.locator(".moments")).toContainText("Bash at the lake");
  await laptop.getByRole("button", { name: "Settings" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("That account was deleted from the server");
  expect(await syncCode(laptop)).toBe("");

  // Starting again is a new account with a new code.
  await laptop.getByRole("button", { name: "Turn on sync" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("synced");
  expect(await syncCode(laptop)).not.toBe(code);
  expect(cloud.state).not.toBeNull();
});

test("a deleted account's code can't be used to link a device", async ({ browser }) => {
  const cloud = newCloud();
  const { phone, code } = await twoDevices(browser, cloud);
  await deleteFromServer(phone, cloud);
  const tablet = await device(browser, cloud, code);
  await tablet.getByRole("button", { name: "Settings" }).click();
  await tablet.getByRole("button", { name: "Link with a code" }).click();
  await expect(tablet.locator("#syncMsg")).toContainText("No account uses that code");
  await expect(tablet.getByRole("button", { name: "Turn on sync" })).toBeVisible();
  expect(cloud.state).toBeNull();
});

test("sync turned on while offline still makes the account once the server answers", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await phone.route("**/api/**", (r) => r.abort());
  await phone.getByRole("button", { name: "Settings" }).click();
  await phone.getByRole("button", { name: "Turn on sync" }).click();
  await expect(phone.locator("#syncStatus")).toContainText("offline");
  await phone.unroute("**/api/**");
  await serve(phone, cloud);
  await phone.reload();
  await expect.poll(() => cloud.state).not.toBeNull();
});

test("turning on sync asks you to save your code; downloading it answers, and it stays answered", async ({
  browser,
}) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  const ask = phone.locator("#syncSave");
  await phone.getByRole("button", { name: "Settings" }).click();
  await expect(ask).toBeHidden(); // nothing to save yet
  await phone.getByRole("button", { name: "Turn on sync" }).click();
  await expect(ask).toContainText("Save your sync code");

  // Closing Settings without saving it keeps the line there, and nothing pops up.
  await phone.reload();
  await phone.getByRole("button", { name: "Settings" }).click();
  await expect(ask).toBeVisible();

  const waiting = phone.waitForEvent("download");
  await phone.getByRole("button", { name: "Download sync code" }).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe("quest-log-sync-code.txt");
  const code = await syncCode(phone);
  const text = await readFile(await file.path(), "utf8");
  expect(text).toContain(code);
  expect(text).toContain(new URL(phone.url()).origin);
  await expect(phone.locator("#syncMsg")).toContainText("Saved to your downloads");
  await expect(ask).toBeHidden();
  await expect(phone.getByText(code)).toHaveCount(0); // the code itself never goes on screen

  await phone.reload();
  await phone.getByRole("button", { name: "Settings" }).click();
  await expect(phone.locator("#syncStatus")).toContainText("synced");
  await expect(ask).toBeHidden();
  await expect(phone.getByRole("button", { name: "Download sync code" })).toBeVisible(); // still there when you need it
});

test("a device linked with the code isn't asked to save it", async ({ browser }) => {
  const { laptop } = await twoDevices(browser, newCloud());
  await laptop.getByRole("button", { name: "Settings" }).click();
  await expect(laptop.getByRole("button", { name: "Download sync code" })).toBeVisible();
  await expect(laptop.locator("#syncSave")).toBeHidden();
});

test("turning sync off warns you if the code was never saved, since it's forgotten here", async ({ browser }) => {
  const phone = await device(browser, newCloud());
  await turnOnSync(phone);
  const asked: string[] = [];
  phone.removeAllListeners("dialog");
  phone.on("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await phone.getByRole("button", { name: "Settings" }).click();
  const off = phone.getByRole("button", { name: "Turn off sync" });
  await off.click();
  await expect.poll(() => asked.at(-1)).toContain("You haven't saved your sync code");
  const waiting = phone.waitForEvent("download");
  await phone.getByRole("button", { name: "Download sync code" }).click();
  await waiting;
  await off.click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).not.toContain("You haven't saved");
  expect(await syncCode(phone)).not.toBe(""); // both were cancelled, so sync is still on
});

test("if a code leaks: following the steps in Settings gives a new code and keeps everything", async ({ browser }) => {
  const cloud = newCloud();
  const phone = await device(browser, cloud);
  await phone.getByRole("button", { name: "Settings" }).click();
  const steps = phone.locator("#syncLeak");
  await expect(steps).toBeHidden(); // no code yet, so nothing to leak
  await phone.keyboard.press("Escape");
  await turnOnSync(phone);
  await logMood(phone, "3 out of 10, Rough", { note: "a private note" });
  await phone.getByRole("button", { name: "Collect" }).click();
  await addPhoto(phone, "Bash at the lake");
  await expect.poll(() => cloud.files.size).toBe(1);
  await uploaded(phone, cloud);
  const leaked = await syncCode(phone);

  await phone.getByRole("button", { name: "Settings" }).click();
  await steps.getByText("Does someone else have your code?").click();
  await phone.locator("#syncDelete").click();
  await phone.locator("#syncDelete").click();
  await expect.poll(() => cloud.state).toBeNull();
  await expect(steps.getByText("Turn on sync")).toBeVisible(); // the next step is still on screen
  await phone.getByRole("button", { name: "Turn on sync" }).click();
  await expect(phone.locator("#syncSave")).toBeVisible(); // a new code, so it needs saving
  await expect.poll(() => cloud.files.size).toBe(1);
  await uploaded(phone, cloud);
  const fresh = await syncCode(phone);
  expect(fresh).not.toBe(leaked);

  // Another device gets everything with the new code.
  const laptop = await device(browser, cloud, fresh);
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#backupStatus")).toContainText("1 file");
  await laptop.keyboard.press("Escape");
  await laptop.getByRole("tab", { name: "Journey" }).click();
  await expect(laptop.locator(".moments")).toContainText("Bash at the lake");
  await expect(laptop.locator(".log")).toContainText("a private note");
});
