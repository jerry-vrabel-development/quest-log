// Design note 0005, part 3: the device makes the drop-box keys, opens check-ins Claude locked on the
// server, folds them into its sealed log, and tells the server which ones it opened.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { sealCheckin, type InboxItem } from "../src/core/inbox";
import type { LogEvent, Mood, State } from "../src/core/types";

type MoodEvent = Extract<LogEvent, { t: "mood" }>;
type Shared = State & { vault?: string };
interface Cloud {
  state: { state: Shared; updatedAt: number } | null;
  /** Every PUT body, newest last. */
  puts: { inboxDone?: number[]; state: Shared }[];
}

// A fake of the Worker's state routes that keeps the drop box the way `keepInbox` in src/worker/api.ts does.
async function serve(page: Page, cloud: Cloud) {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path === "/api/state" && req.method() === "GET")
      return cloud.state ? json({ ...cloud.state, tz: "America/Chicago" }) : json({ error: "no_account" }, 404);
    if (path === "/api/state" && req.method() === "PUT") {
      const body = req.postDataJSON() as { state: Shared; updatedAt: number; create?: boolean; inboxDone?: number[] };
      if (!cloud.state && !body.create) return json({ error: "no_account" }, 404);
      cloud.puts.push({ state: body.state, ...(body.inboxDone ? { inboxDone: body.inboxDone } : {}) });
      const done = new Set(body.inboxDone ?? []);
      const kept = [...(cloud.state?.state.inbox ?? []), ...(body.state.inbox ?? [])].filter((i) => !done.has(i.at));
      const next: Shared = { ...body.state };
      if (kept.length) next.inbox = [...new Map(kept.map((i) => [i.at, i])).values()];
      else delete next.inbox;
      next.inboxKey ??= cloud.state?.state.inboxKey;
      cloud.state = { state: next, updatedAt: body.updatedAt };
      return json({ ok: true, updatedAt: body.updatedAt });
    }
    return json({ error: "not_found" }, 404);
  });
}

const opened: BrowserContext[] = [];
test.afterEach(async () => {
  for (const c of opened.splice(0)) await c.close();
});

async function device(browser: Browser, cloud: Cloud, prompt = "") {
  const context = await browser.newContext({ serviceWorkers: "block" });
  opened.push(context);
  const page = await context.newPage();
  await page.addInitScript(() => {
    for (const k of ["quest-log-splash", "quest-log-welcome"]) localStorage.setItem(k, "0");
    localStorage.setItem("news-seen", "all");
  });
  if (prompt) page.on("dialog", (d) => void d.accept(prompt));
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

const syncCode = (page: Page) =>
  page.evaluate(() => (JSON.parse(localStorage.getItem("quest-log-sync") ?? "{}") as { code: string }).code);
const localState = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("quest-log-v2") ?? "{}") as State);

/** What Claude's log_mood does on the server: lock a check-in into the box, and save. */
async function claudeLogs(cloud: Cloud, note: string, at: number): Promise<InboxItem> {
  const S = cloud.state!.state;
  const day = new Date(at).toISOString().slice(0, 10);
  const mood: Mood = { at, day, v: 4, s: 10, note, via: "claude" };
  const event: MoodEvent = { t: "mood", at, day, v: 4, s: 10, note, xp: 0, via: "claude" };
  const item = await sealCheckin(S.inboxKey!, mood, event);
  S.inbox = [...(S.inbox ?? []), item];
  cloud.state!.updatedAt = Date.now() + 60_000; // the server's copy is now the newer one
  return item;
}

test("turning on sync makes the drop-box keys: the public half readable, the private half sealed", async ({
  browser,
}) => {
  const cloud: Cloud = { state: null, puts: [] };
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await expect.poll(() => cloud.state?.state.inboxKey?.kty).toBe("EC");
  const onServer = cloud.state!.state;
  expect(onServer.inboxKey!.d).toBeUndefined();
  expect(onServer.inboxPrivate).toBeUndefined();
  expect(JSON.stringify(onServer)).not.toContain((await localState(phone)).inboxPrivate!.d!);
});

test("a check-in Claude locked on the server opens on the device, and the server is told to drop it", async ({
  browser,
}) => {
  const cloud: Cloud = { state: null, puts: [] };
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await expect.poll(() => cloud.state?.state.inboxKey).toBeTruthy();
  const item = await claudeLogs(cloud, "sore after the walk", Date.now() - 5 * 60_000);
  await phone.reload(); // opening the app pulls
  await expect.poll(async () => (await localState(phone)).moods.map((m) => m.note)).toContain("sore after the walk");
  const local = await localState(phone);
  expect(local.inbox).toBeUndefined();
  expect(local.log.some((e) => e.t === "mood" && e.at === item.at)).toBe(true);
  await expect.poll(() => cloud.puts.at(-1)?.inboxDone).toEqual([item.at]);
  expect(cloud.state!.state.inbox).toBeUndefined();
  expect(JSON.stringify(cloud.state)).not.toContain("sore after the walk");
});

test("it opens the box even when this device has newer changes than the server", async ({ browser }) => {
  const cloud: Cloud = { state: null, puts: [] };
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await expect.poll(() => cloud.state?.state.inboxKey).toBeTruthy();
  const item = await claudeLogs(cloud, "logged from the bus", Date.now() - 5 * 60_000);
  cloud.state!.updatedAt = 1; // the device's copy is newer: it would normally just upload
  await phone.reload();
  await expect.poll(async () => (await localState(phone)).moods.map((m) => m.note)).toContain("logged from the bus");
  await expect.poll(() => cloud.puts.at(-1)?.inboxDone).toEqual([item.at]);
  expect(cloud.state!.state.inbox).toBeUndefined();
});

test("a device linked with the code gets the same key and opens the box too", async ({ browser }) => {
  const cloud: Cloud = { state: null, puts: [] };
  const phone = await device(browser, cloud);
  await turnOnSync(phone);
  await expect.poll(() => cloud.state?.state.inboxKey).toBeTruthy();
  const key = cloud.state!.state.inboxKey!;
  await claudeLogs(cloud, "from the laptop's view", Date.now() - 5 * 60_000);
  const laptop = await device(browser, cloud, await syncCode(phone));
  await laptop.getByRole("button", { name: "Settings" }).click();
  await laptop.getByRole("button", { name: "Link with a code" }).click();
  await expect(laptop.locator("#syncStatus")).toContainText("synced");
  await expect
    .poll(async () => (await localState(laptop)).moods.map((m) => m.note))
    .toContain("from the laptop's view");
  expect((await localState(laptop)).inboxKey).toEqual(key); // no second key pair
  expect(cloud.state!.state.inboxKey).toEqual(key);
});
