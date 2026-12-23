// The service worker's push handler (#97): the server's push is empty, so the worker fetches the
// waiting notifications from the outbox with the sync code and shows them.
import { startServer, stopServer, waitForOfflineReady } from "./helpers";
import { expect, test } from "@playwright/test";

test.use({
  serviceWorkers: "allow",
  // Playwright's default headless shell can't grant notification permission, so showNotification
  // always fails there. Full Chromium (in new headless mode) can. WebKit keeps its default.
  channel: async ({ browserName }, use) => {
    await use(browserName === "chromium" ? "chromium" : undefined);
  },
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("quest-log-splash") === null) localStorage.setItem("quest-log-splash", "0");
    if (localStorage.getItem("quest-log-welcome") === null) localStorage.setItem("quest-log-welcome", "0");
    // No quests: after 9 a.m. the app would add its own reminder for a starter quest to the ones counted here.
    if (localStorage.getItem("quest-log-v2") === null)
      localStorage.setItem("quest-log-v2", JSON.stringify({ quests: [], log: [], moods: [] }));
  });
});

test("push: an empty push shows the waiting notifications from the outbox", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium", "Delivering a push message needs the Chrome DevTools Protocol (Chromium only)");
  test.setTimeout(45_000); // up to 20 s of waiting for the notification, plus the server and worker start
  const port = 4300 + info.parallelIndex;
  const origin = `http://localhost:${String(port)}`;
  const outbox = { items: [{ title: "Walk Bash", body: "Leash on, out the door", tag: "q-4" }] };
  const server = await startServer(port, { TEST_OUTBOX: JSON.stringify(outbox), TEST_SYNC_CODE: "test-sync-code" });
  try {
    await page.context().grantPermissions(["notifications"], { origin });
    const cdp = await page.context().newCDPSession(page);
    const registrationId = new Promise<string>((resolve) => {
      cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
        const reg = registrations.find((r) => r.scopeURL.startsWith(origin) && !r.isDeleted);
        if (reg) resolve(reg.registrationId);
      });
    });
    await cdp.send("ServiceWorker.enable");

    await page.goto(origin + "/");
    await waitForOfflineReady(page);
    // What the app stores when sync is on: the code the service worker uses to fetch the outbox.
    await page.evaluate(async () => {
      const c = await caches.open("quest-log-config");
      await c.put("/__config", new Response(JSON.stringify({ code: "test-sync-code" })));
    });

    // A worker takes control of the page while it's still activating, and a push sent then is dropped.
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
      .toBe("activated");

    // The server's push carries no payload; the worker has to fetch what to show.
    const deliver = async () =>
      cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId: await registrationId, data: "" });
    const shown = () =>
      page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return (await reg.getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag }));
      });
    // A push that reaches the worker always shows something (the outbox, or a generic nudge), so an
    // empty list means DevTools dropped the delivery. On a busy machine it sometimes does (full runs on
    // Jerry's laptop, Dec 21 and 23). Deliver again, at most twice, and record it so it's visible.
    let deliveries = 1;
    let lastSent = Date.now();
    await deliver();
    await expect
      .poll(
        async () => {
          const now = await shown();
          if (!now.length && deliveries < 3 && Date.now() - lastSent > 5000) {
            deliveries++;
            lastSent = Date.now();
            await deliver();
          }
          return now;
        },
        { timeout: 20_000, message: "the worker should show the outbox's notifications" },
      )
      .toEqual(outbox.items);
    if (deliveries > 1)
      info.annotations.push({ type: "push redelivered", description: `${String(deliveries)} deliveries` });
  } finally {
    await stopServer(server);
  }
});
