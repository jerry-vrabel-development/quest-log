import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { State } from "../../src/core/types";
import { MAX_STATE_BYTES, MAX_UPLOAD_BYTES } from "../../src/core/room";
import { PACK_PREFIX, packState } from "../../src/core/pack";
import { getUser, usersWithPush } from "../../src/worker/db";
import { handleApi, type ApiEnv } from "../../src/worker/api";
import type { PushSender } from "../../src/worker/push";
import { sha256Hex } from "../../src/core/vault";
import { createD1, type TestD1 } from "../helpers/d1";
import { createR2, type TestR2 } from "../helpers/r2";
import { CODE, OTHER_CODE, emptyState, quest } from "../helpers/fixtures";
import { body as read } from "../helpers/http";

let env: ApiEnv & { DB: TestD1; MEDIA: TestR2 };
let push: Mock<PushSender>;
/** Claude's connections in the fake OAuth provider: grant id → account id. */
let grants: Map<string, string>;

/** Lists one grant per page, so deleting has to follow the cursor. */
const oauth = () =>
  ({
    listUserGrants: async (userId: string, opts?: { cursor?: string }) => {
      const mine = [...grants].filter(([, user]) => user === userId).map(([id]) => ({ id }));
      const at = Number(opts?.cursor ?? 0);
      return { items: mine.slice(at, at + 1), ...(at + 1 < mine.length ? { cursor: String(at + 1) } : {}) };
    },
    revokeGrant: async (id: string) => {
      grants.delete(id);
    },
  }) as unknown as ApiEnv["OAUTH_PROVIDER"];

beforeEach(() => {
  grants = new Map();
  env = {
    DB: createD1(),
    MEDIA: createR2(),
    OAUTH_PROVIDER: oauth(),
    VAPID_PUBLIC_KEY: "test-public-key",
    VAPID_PRIVATE_JWK: "{}",
    VAPID_SUBJECT: "mailto:t@x",
  };
  push = vi.fn<PushSender>(async () => 1);
});

interface CallOptions {
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is (for malformed bodies). */
  raw?: string;
  /** Sync code for the Authorization header; null sends none. */
  code?: string | null;
}

function call(method: string, path: string, { body, code = CODE, raw }: CallOptions = {}): Promise<Response> {
  const init: RequestInit = { method, headers: code ? { Authorization: `Bearer ${code}` } : {} };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) init.body = JSON.stringify(body);
  return handleApi(new Request(`https://q.test${path}`, init), env, { push });
}
/** Saves a state the way a device that just turned on sync does: `create` makes the account if it's missing. */
const put = (state: State, extra: Record<string, unknown> = {}, code = CODE) =>
  call("PUT", "/api/state", { body: { state, updatedAt: 2000, tz: "America/Chicago", create: true, ...extra }, code });
const count = async (table: string) =>
  ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>()) ?? { n: 0 }).n;

describe("auth", () => {
  it("serves the VAPID key without auth", async () => {
    const res = await call("GET", "/api/config", { code: null });
    expect(await read(res)).toEqual({ vapidPublicKey: "test-public-key" });
  });

  it.each([null, "short", "has spaces in it but is long enough to pass length"])(
    "rejects sync code %j",
    async (code) => {
      const res = await call("GET", "/api/state", { code });
      expect(res.status).toBe(401);
    },
  );

  it("404s unknown routes", async () => {
    expect((await call("GET", "/api/nope")).status).toBe(404);
  });
});

describe("state sync", () => {
  it("404s before the first upload, then round-trips the state", async () => {
    expect((await call("GET", "/api/state")).status).toBe(404);
    const state = emptyState({ quests: [quest(1)] });
    expect(await read(await put(state))).toEqual({ ok: true, updatedAt: 2000 });
    const got = await read(await call("GET", "/api/state"));
    expect(got).toEqual({ state, updatedAt: 2000, tz: "America/Chicago" });
  });

  it("only makes a new account when asked to", async () => {
    const res = await put(emptyState(), { create: false, force: true });
    expect(res.status).toBe(404);
    expect(await read(res)).toEqual({ error: "no_account" });
    expect(await count("users")).toBe(0);
    await put(emptyState());
    expect((await put(emptyState({ xp: 5 }), { create: false, updatedAt: 3000 })).status).toBe(200);
  });

  it("refuses an older write with 409 so the client pulls first", async () => {
    await put(emptyState(), { updatedAt: 5000 });
    const res = await put(emptyState(), { updatedAt: 4000 });
    expect(res.status).toBe(409);
    expect(await read(res)).toEqual({ error: "conflict", updatedAt: 5000 });
  });

  it("lets force overwrite (used when restoring a backup)", async () => {
    await put(emptyState(), { updatedAt: 5000 });
    expect((await put(emptyState({ xp: 99 }), { updatedAt: 4000, force: true })).status).toBe(200);
    expect((await read(await call("GET", "/api/state"))).state.xp).toBe(99);
  });

  it("keeps each sync code's data separate", async () => {
    await put(emptyState({ xp: 1 }));
    expect((await call("GET", "/api/state", { code: OTHER_CODE })).status).toBe(404);
  });

  it("falls back to Chicago for an invalid time zone", async () => {
    await put(emptyState(), { tz: "Nowhere/Land" });
    expect((await read(await call("GET", "/api/state"))).tz).toBe("America/Chicago");
  });

  it.each([
    ["malformed JSON", { raw: "{nope" }, 400],
    ["missing quests", { body: { state: {} } }, 400],
    [
      "an upload over the upload limit",
      { raw: JSON.stringify({ state: { quests: [], pad: "x".repeat(MAX_UPLOAD_BYTES) } }) },
      413,
    ],
    ["an upload over the limit in bytes, though not in characters", { raw: "é".repeat(MAX_UPLOAD_BYTES / 2 + 1) }, 413],
  ])("rejects %s", async (_, opts, status) => {
    expect((await call("PUT", "/api/state", opts)).status).toBe(status);
  });

  it("takes a record of years, and stays under D1's 2 MB for a row", async () => {
    const state = { ...emptyState(), pad: "x".repeat(1_700_000) };
    expect((await put(state)).status).toBe(200);
    expect(MAX_STATE_BYTES).toBeLessThanOrEqual(1_900_000);
  });
});

describe("push subscriptions and outbox", () => {
  const endpoint = "https://push.example.com/send/abc";
  beforeEach(async () => {
    await put(emptyState());
  });

  it("validates the endpoint", async () => {
    expect((await call("POST", "/api/subscribe", { body: { endpoint: "http://insecure" } })).status).toBe(400);
    expect((await call("POST", "/api/subscribe", { raw: "nope" })).status).toBe(400);
  });

  it("subscribes and unsubscribes", async () => {
    await call("POST", "/api/subscribe", { body: { endpoint } });
    expect(await count("subs")).toBe(1);
    await call("DELETE", "/api/subscribe", { body: { endpoint } });
    expect(await count("subs")).toBe(0);
  });

  it("can't unsubscribe someone else's device", async () => {
    await call("POST", "/api/subscribe", { body: { endpoint } });
    await call("DELETE", "/api/subscribe", { body: { endpoint }, code: OTHER_CODE });
    expect(await count("subs")).toBe(1);
  });

  it("test push queues a notification that the outbox hands out exactly once", async () => {
    const res = await call("POST", "/api/test-push");
    expect(await read(res)).toEqual({ ok: true, sent: 1 });
    expect(push).toHaveBeenCalledOnce();

    const first = await read(await call("GET", "/api/outbox"));
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({ title: "Quest Log test" });
    expect((await read(await call("GET", "/api/outbox"))).items).toEqual([]);
  });

  it("another user's outbox stays private", async () => {
    await call("POST", "/api/test-push");
    expect((await read(await call("GET", "/api/outbox", { code: OTHER_CODE }))).items).toEqual([]);
  });
});

describe("sealed private part", () => {
  const sealedState = (vault?: unknown) => ({
    ...emptyState({ quests: [quest(1)] }),
    ...(vault === undefined ? {} : { vault }),
  });

  it("stores the sealed part as it is and gives it back", async () => {
    expect((await put(sealedState("c2VhbGVk"))).status).toBe(200);
    expect((await read(await call("GET", "/api/state"))).state.vault).toBe("c2VhbGVk");
  });

  it("keeps the sealed part when an older app version saves without it", async () => {
    await put(sealedState("c2VhbGVk"));
    await put(sealedState(), { updatedAt: 3000 });
    expect((await read(await call("GET", "/api/state"))).state.vault).toBe("c2VhbGVk");
  });

  it("rejects a sealed part that isn't a string", async () => {
    expect((await put(sealedState({ moods: [] }))).status).toBe(400);
  });
});

describe("delete my data", () => {
  it("removes everything the server holds for the account, files included, and nothing of anyone else's", async () => {
    await put(emptyState({ quests: [quest(1)] }));
    await call("POST", "/api/subscribe", { body: { endpoint: "https://push.example/1" } });
    const mediaReq = (code: string) =>
      handleApi(
        new Request("https://q.test/api/media/aaaaaaaa-0001", {
          method: "PUT",
          headers: { Authorization: `Bearer ${code}`, "content-length": "3" },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
        { push },
      );
    await mediaReq(CODE);
    await put(emptyState({ quests: [quest(2)] }), {}, OTHER_CODE);
    await mediaReq(OTHER_CODE);

    const res = await call("DELETE", "/api/account");
    expect(await read(res)).toEqual({ ok: true, files: 1 });
    expect((await call("GET", "/api/state")).status).toBe(404);
    expect(await count("subs")).toBe(0);
    expect(await count("media")).toBe(1); // the other account's
    expect(env.MEDIA.objects.size).toBe(1);
    expect((await call("GET", "/api/state", { code: OTHER_CODE })).status).toBe(200);
  });

  it("stays deleted: a device that still has the code can't bring any of it back", async () => {
    await put(emptyState({ quests: [quest(1)] }));
    await call("DELETE", "/api/account");
    const upload = new Request("https://q.test/api/media/aaaaaaaa-0001", {
      method: "PUT",
      headers: { Authorization: `Bearer ${CODE}`, "content-length": "3" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect((await put(emptyState({ quests: [quest(1)] }), { create: undefined, force: true })).status).toBe(404);
    expect((await handleApi(upload, env, { push })).status).toBe(404);
    expect((await call("POST", "/api/subscribe", { body: { endpoint: "https://push.example/1" } })).status).toBe(404);
    await call("POST", "/api/test-push");
    for (const table of ["users", "media", "subs", "outbox"]) expect(await count(table), table).toBe(0);
    expect(env.MEDIA.objects.size).toBe(0);
  });

  it("an upload that finishes during the delete leaves no file behind", async () => {
    await put(emptyState());
    const store = env.MEDIA.put.bind(env.MEDIA);
    env.MEDIA.put = (async (key: string, value: ReadableStream) => {
      const saved = await store(key, value);
      await env.DB.prepare("DELETE FROM users").run(); // the account goes while the file is being stored
      return saved;
    }) as unknown as typeof env.MEDIA.put;
    const upload = new Request("https://q.test/api/media/aaaaaaaa-0001", {
      method: "PUT",
      headers: { Authorization: `Bearer ${CODE}`, "content-length": "3" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect((await handleApi(upload, env, { push })).status).toBe(404);
    expect(env.MEDIA.objects.size).toBe(0);
    expect(await count("media")).toBe(0);
  });

  it("revokes every Claude connection for the account, and nobody else's", async () => {
    await put(emptyState());
    const [me, other] = [await sha256Hex(CODE), await sha256Hex(OTHER_CODE)];
    grants = new Map([
      ["a", me],
      ["b", me],
      ["c", other],
    ]);
    await call("DELETE", "/api/account");
    expect([...grants.keys()]).toEqual(["c"]);
  });

  it("if revoking fails, it says so and the account is still there to try again", async () => {
    await put(emptyState());
    const revoke = vi.spyOn(env.OAUTH_PROVIDER, "listUserGrants").mockRejectedValueOnce(new Error("KV is down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await call("DELETE", "/api/account")).status).toBe(500);
    expect(await count("users")).toBe(1);
    expect((await call("DELETE", "/api/account")).status).toBe(200);
    expect(await count("users")).toBe(0);
    revoke.mockRestore();
    log.mockRestore();
  });

  it("needs the sync code", async () => {
    expect((await call("DELETE", "/api/account", { code: null })).status).toBe(401);
  });
});

describe("state is stored packed (gzip) in D1", () => {
  const stored = (code = CODE) =>
    (async () => {
      const id = await sha256Hex(code);
      return (env.DB.raw.prepare("SELECT state FROM users WHERE id = ?").get(id) as { state: string }).state;
    })();

  it("stores the packed form and gives back the same state", async () => {
    const S = emptyState();
    S.quests = [quest(1, { name: "Walk Bash" })];
    expect((await put(S)).status).toBe(200);
    expect((await stored()).startsWith(PACK_PREFIX)).toBe(true);
    const got = (await read(await call("GET", "/api/state"))) as { state: State };
    expect(got.state.quests[0]?.name).toBe("Walk Bash");
  });

  it("still reads a row saved before packing, and packs it on the next save", async () => {
    const id = await sha256Hex(CODE);
    const S = emptyState();
    S.xp = 40;
    env.DB.raw
      .prepare("INSERT INTO users (id, state, tz, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, JSON.stringify(S), "America/Chicago", 1000);
    expect((await getUser(env.DB, id))?.state.xp).toBe(40);
    expect((await put(S, { create: false })).status).toBe(200);
    expect((await stored()).startsWith(PACK_PREFIX)).toBe(true);
  });

  it("measures the limit on what's stored: a big record that packs small is taken", async () => {
    const S = emptyState() as State & { pad?: string };
    S.pad = "Walk Bash, dishes, stretch. ".repeat(Math.ceil(MAX_STATE_BYTES / 20));
    expect(JSON.stringify(S).length).toBeGreaterThan(MAX_STATE_BYTES);
    expect((await put(S)).status).toBe(200);
  });

  it("refuses a record that's still too big once packed, and stores nothing", async () => {
    const S = emptyState() as State & { pad?: string };
    const bytes = new Uint8Array(MAX_STATE_BYTES);
    for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
    S.pad = Buffer.from(bytes).toString("base64"); // random: barely packs
    expect((await packState(JSON.stringify(S))).length).toBeGreaterThan(MAX_STATE_BYTES);
    const res = await put(S);
    expect(res.status).toBe(413);
    expect(await read(res)).toEqual({ error: "too_large" });
    expect(await getUser(env.DB, await sha256Hex(CODE))).toBeNull();
  });

  it("gives the reminder job unpacked state", async () => {
    expect((await put(emptyState())).status).toBe(200);
    const id = await sha256Hex(CODE);
    env.DB.raw
      .prepare("INSERT INTO subs (endpoint, user_id, created_at) VALUES (?, ?, ?)")
      .run("https://p.test/1", id, 1);
    const users = await usersWithPush(env.DB);
    expect(users).toHaveLength(1);
    expect(JSON.parse(users.map((u) => u.state).join(""))).toMatchObject({ quests: [] });
  });
});

describe("the sealed drop box (design note 0005)", () => {
  const item = (at: number) => ({ at, day: "2026-12-24", xp: 0, box: `box-${String(at)}` });
  const key = { kty: "EC", crv: "P-256", x: "xx", y: "yy" };
  const withInbox = (inbox?: unknown, extra: Record<string, unknown> = {}): State => ({
    ...emptyState({ quests: [quest(1)] }),
    ...((inbox === undefined ? {} : { inbox }) as Partial<State>),
    ...extra,
  });
  const stored = async () => (await read(await call("GET", "/api/state"))).state as State;

  it("keeps locked check-ins and the drop-box key when an older app version saves without them", async () => {
    await put(withInbox([item(1), item(2)], { inboxKey: key }));
    await put(withInbox(), { updatedAt: 3000 });
    const S = await stored();
    expect(S.inbox?.map((i) => i.at)).toEqual([1, 2]);
    expect(S.inboxKey).toEqual(key);
  });

  it("drops only the ones the device says it opened, so one Claude logged meanwhile survives", async () => {
    await put(withInbox([item(1), item(2)], { inboxKey: key }));
    // Claude logs a third while the device is folding the first two.
    await put(withInbox([item(1), item(2), item(3)], { inboxKey: key }), { updatedAt: 2500 });
    await put(withInbox([], { inboxKey: key }), { updatedAt: 3000, inboxDone: [1, 2] });
    expect((await stored()).inbox?.map((i) => i.at)).toEqual([3]);
  });

  it("an emptied box with everything opened is stored as no box at all", async () => {
    await put(withInbox([item(1)], { inboxKey: key }));
    await put(withInbox([], { inboxKey: key }), { updatedAt: 3000, inboxDone: [1] });
    expect((await stored()).inbox).toBeUndefined();
  });

  it("never stores the list of opened ones, or a malformed box", async () => {
    await put(withInbox([item(1), { at: "x" }], { inboxKey: key }), { inboxDone: [] });
    const S = (await stored()) as State & { inboxDone?: unknown };
    expect(S.inbox?.map((i) => i.at)).toEqual([1]);
    expect(S.inboxDone).toBeUndefined();
  });
});
