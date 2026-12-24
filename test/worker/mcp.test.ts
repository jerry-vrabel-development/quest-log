import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeInboxKeys, openInboxItem } from "../../src/core/inbox";
import { unpackState } from "../../src/core/pack";
import { MAX_STATE_BYTES } from "../../src/core/room";
import type { State } from "../../src/core/types";
import { PROTOCOL_VERSIONS, handleMcp } from "../../src/worker/mcp/server";
import { TOOLS } from "../../src/worker/mcp/tools";
import { createD1, type TestD1 } from "../helpers/d1";
import { emptyState, quest, seedUser } from "../helpers/fixtures";
import { body, type Json } from "../helpers/http";

// Freeze "now" at 10am Oct 22 2026 in Chicago (the user's zone).
const NOW = Date.parse("2026-10-22T15:00:00Z");
let env: { DB: D1Database & TestD1 };
let userId: string;
let nextId: number;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  env = { DB: createD1() };
  nextId = 1;
  userId = await seedUser(
    env.DB,
    emptyState({
      quests: [
        quest(1, { name: "Walk Bash", g: "Bash", due: "2026-10-18", repeat: "daily", xp: 10 }),
        quest(2, { name: "Apply to one job", g: "Career", due: "2026-10-22", xp: 20 }),
        quest(3, { name: "Fix headline", g: "Career", xp: 15 }),
      ],
      nextId: 4,
    }),
  );
});
afterEach(() => vi.useRealTimers());

async function rpc(method: string, params?: Json, { id = nextId++, as = userId } = {}): Promise<Json> {
  const req = new Request("https://q.test/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return body(await handleMcp(req, env, { props: { userId: as } }));
}
async function tool(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const r = await rpc("tools/call", { name, arguments: args });
  return { text: r.result.content[0].text, isError: !!r.result.isError };
}
const state = async (): Promise<State> =>
  JSON.parse(
    await unpackState((await env.DB.prepare("SELECT state FROM users").first<{ state: string }>())!.state),
  ) as State;

describe("protocol", () => {
  it("negotiates the protocol version", async () => {
    expect((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion).toBe("2025-06-18");
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe(
      PROTOCOL_VERSIONS[0],
    );
  });

  it("advertises tools with annotations", async () => {
    const { tools } = (await rpc("tools/list")).result as { tools: Json[] };
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(tools.find((t) => t.name === "delete_quest").annotations.destructiveHint).toBe(true);
  });

  it("acknowledges notifications with 202 and no body", async () => {
    const req = new Request("https://q.test/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    const res = await handleMcp(req, env, { props: { userId } });
    expect(res.status).toBe(202);
  });

  it.each(["GET", "DELETE", "PUT"])("rejects %s with 405", async (method) => {
    expect((await handleMcp(new Request("https://q.test/mcp", { method }), env, {})).status).toBe(405);
  });

  it("returns JSON-RPC errors for bad input", async () => {
    const send = async (raw: string): Promise<Json> =>
      body(await handleMcp(new Request("https://q.test/mcp", { method: "POST", body: raw }), env, {}));
    expect((await send("{nope")).error.code).toBe(-32700);
    expect((await send("[]")).error.code).toBe(-32600);
    expect((await send(JSON.stringify({ id: 1, method: "ping" }))).error.code).toBe(-32600);
    expect((await rpc("no/such/method")).error.code).toBe(-32601);
    expect((await rpc("tools/call", { name: "hack" })).error.code).toBe(-32602);
  });
});

describe("tools", () => {
  it("list_quests 'now' rolls missed dailies to today and shows the user's date", async () => {
    const { text } = await tool("list_quests");
    expect(text).toContain("Today is 2026-10-22 (America/Chicago)");
    expect(text).toMatch(/Today:\n {2}#1 Walk Bash · due 2026-10-22 · repeats daily.*\n {2}#2 Apply to one job/);
    expect(text).not.toContain("OVERDUE");
    expect(text).toMatch(/Anytime:\n {2}#3 Fix headline/);
  });

  it("add_quests adds with defaults and can record something already done", async () => {
    const { text } = await tool("add_quests", {
      quests: [
        { name: "Plaster ceiling", tiny: "Mix one batch", category: "House", due: "2026-10-23" },
        { name: "Neck stretch", done: true, xp: 5 },
      ],
    });
    expect(text).toContain("Added #4 Plaster ceiling · due 2026-10-23 · [House] +15xp · tiny step: Mix one batch");
    expect(text).toContain('Completed "Neck stretch" (+5 XP).');
    const S = await state();
    expect(S.quests.map((q) => q.id)).toEqual([1, 2, 3, 4, 5]);
    expect(S.xp).toBe(5);
    expect(S.rewards).toEqual([{ name: "Neck stretch", xp: 5, at: NOW, g: "My quests" }]); // the area picks the companion
  });

  it("a save that lands just after the account is deleted doesn't bring it back", async () => {
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (/^(UPDATE users|INSERT INTO users)/.test(sql.trim())) void prepare("DELETE FROM users").run(); // deleted mid-call
      return prepare(sql);
    });
    const r = await tool("add_quests", { quests: [{ name: "Too late" }] });
    expect(r.text).toContain("No Quest Log data found");
    expect(await prepare("SELECT COUNT(*) AS n FROM users").first()).toEqual({ n: 0 });
  });

  it("won't save a record too big to store, and says where to look", async () => {
    const bytes = new Uint8Array(MAX_STATE_BYTES);
    for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
    const vault = Buffer.from(bytes).toString("base64"); // sealed data: random, so it barely packs
    await env.DB.prepare("UPDATE users SET state = ?1")
      .bind(JSON.stringify(emptyState({ vault } as Partial<State>)))
      .run();
    const r = await tool("add_quests", { quests: [{ name: "One more" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("too big to save from here");
    expect((await state()).quests).toHaveLength(0);
  });

  it("add_quests is all-or-nothing when one quest is invalid", async () => {
    const r = await tool("add_quests", { quests: [{ name: "Fine" }, { name: "Bad", xp: 999 }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/xp must be one of/);
    expect((await state()).quests).toHaveLength(3);
  });

  it("complete_quest completes a one-off and queues its loot roll for the app", async () => {
    const { text } = await tool("complete_quest", { id: 2 });
    expect(text).toBe('Completed "Apply to one job" (+20 XP). Loot rolls when the user opens Quest Log.');
    const S = await state();
    expect(S.quests[1]).toMatchObject({ done: true, doneAt: NOW });
    expect(S.log[0]).toMatchObject({ t: "quest", via: "claude", day: "2026-10-22" });
    expect(S.days).toEqual(["2026-10-22"]);
    expect(S.updatedAt).toBe(NOW);
    expect((await tool("complete_quest", { id: 2 })).text).toBe('"Apply to one job" is already done.');
  });

  it("complete_quest rolls a repeating quest to tomorrow", async () => {
    expect((await tool("complete_quest", { id: 1 })).text).toContain("Next one is 2026-10-23.");
    expect((await state()).quests[0]).toMatchObject({ due: "2026-10-23", count: 1, done: false });
  });

  it("update_quest changes only the given fields", async () => {
    const { text } = await tool("update_quest", { id: 3, due: "2026-10-24", time: "10:30" });
    expect(text).toBe("Updated #3 Fix headline · due 2026-10-24 10:30 · [Career] +15xp");
    expect((await tool("update_quest", { id: 3, time: "nine" })).isError).toBe(true);
  });

  it("delete_quest removes it; unknown ids are a tool error, not a crash", async () => {
    expect((await tool("delete_quest", { id: 3 })).text).toBe('Deleted "Fix headline".');
    expect(await tool("delete_quest", { id: 3 })).toEqual({
      text: "No quest with id 3. Use list_quests to see ids.",
      isError: true,
    });
  });

  it("log_mood validates the scale and only rewards the first check-in of the day", async () => {
    expect((await tool("log_mood", { value: 11 })).isError).toBe(true);
    expect((await tool("log_mood", { value: 4, note: "sore back" })).text).toBe(
      `Logged mood 4/10 (Low): "sore back". +5 XP. (id ${NOW})`,
    );
    vi.setSystemTime(NOW + 60_000);
    expect((await tool("log_mood", { value: 5 })).text).toBe(`Logged mood 5/10 (Meh). (id ${NOW + 60_000})`);
    const S = await state();
    expect(S.moods.map((m) => m.v)).toEqual([4, 5]);
    expect(S.xp).toBe(5);
  });

  it("log_mood and edit_mood take tags, and list_moods shows them", async () => {
    const { text } = await tool("log_mood", { value: 6, tags: ["walked Bash", "Walked bash", "outside"] });
    expect(text).toContain("Tags: walked Bash, outside");
    expect((await state()).moods[0]?.tags).toEqual(["walked Bash", "outside"]);
    expect((await tool("edit_mood", { id: NOW, tags: ["outside"] })).text).toContain("Tags: outside");
    expect((await tool("list_moods")).text).toContain("Tags: outside");
    expect((await tool("edit_mood", { id: NOW, tags: "outside" })).isError).toBe(true);
  });

  it("log_mood records extras in words, ignoring anything off the scale", async () => {
    expect(
      (await tool("log_mood", { value: 3, anxiety: 4, energy: 1, focus: 9, sleep: "4 hours", note: "rough night" }))
        .text,
    ).toBe(
      `Logged mood 3/10 (Rough) · Anxiety: High · Energy: Empty · Sleep: 4 hours: "rough night". +5 XP. (id ${NOW})`,
    );
    const [m] = (await state()).moods;
    expect(m).toMatchObject({ v: 3, anxiety: 4, energy: 1, sleep: "4 hours", via: "claude" });
    expect(m).not.toHaveProperty("focus");
  });

  describe("fixing check-ins", () => {
    const MIN = 60_000;
    /** Two check-ins today (10:00 and 10:30am) and one yesterday. */
    beforeEach(async () => {
      vi.setSystemTime(NOW - 24 * 60 * MIN);
      await tool("log_mood", { value: 7, note: "yesterday" });
      vi.setSystemTime(NOW);
      await tool("log_mood", { value: 4, note: "typo'd" });
      vi.setSystemTime(NOW + 30 * MIN);
      await tool("log_mood", { value: 6, energy: 4 });
    });

    it("list_moods shows ids newest first, with the user's local time", async () => {
      expect((await tool("list_moods", { days: 2 })).text).toBe(
        [
          "Check-ins from the last 2 days:",
          `id ${NOW + 30 * MIN} · 2026-10-22 10:30 AM · mood 6/10 (Okay) · Energy: Good`,
          `id ${NOW} · 2026-10-22 10:00 AM · mood 4/10 (Low) · "typo'd"`,
          `id ${NOW - 24 * 60 * MIN} · 2026-10-21 10:00 AM · mood 7/10 (Decent) · "yesterday"`,
        ].join("\n"),
      );
      expect((await tool("list_moods", { days: 1 })).text).not.toContain("2026-10-21");
    });

    it("edit_mood changes only what's given, in the check-in and the activity log", async () => {
      expect((await tool("edit_mood", { id: NOW, value: 5 })).text).toBe(
        `Updated id ${NOW} · 2026-10-22 10:00 AM · mood 5/10 (Meh) · "typo'd"`,
      );
      expect((await tool("edit_mood", { id: NOW, note: "fixed" })).text).toContain('mood 5/10 (Meh) · "fixed"');
      expect((await tool("edit_mood", { id: NOW, note: "" })).text).toMatch(/mood 5\/10 \(Meh\)$/);
      const S = await state();
      expect(S.moods.find((m) => m.at === NOW)).toMatchObject({ v: 5, note: "" });
      expect(S.log.find((e) => e.t === "mood" && e.at === NOW)).toMatchObject({ v: 5, note: "" });
    });

    it("edit_mood rejects bad values and unknown ids without changing anything", async () => {
      expect(await tool("edit_mood", { id: NOW, value: 0 })).toEqual({
        text: "value must be an integer from 1 to 10.",
        isError: true,
      });
      expect((await tool("edit_mood", { id: NOW, note: 5 })).isError).toBe(true);
      expect(await tool("edit_mood", { id: 123, value: 5 })).toEqual({
        text: "No check-in with id 123. Use list_moods to see ids.",
        isError: true,
      });
      expect((await state()).moods.find((m) => m.at === NOW)).toMatchObject({ v: 4, note: "typo'd" });
    });

    it("delete_mood moves the day's XP to the next check-in, or takes it back if it was the only one", async () => {
      const before = (await state()).xp;
      expect((await tool("delete_mood", { id: NOW })).text).toBe("Deleted the 2026-10-22 check-in (mood 4/10).");
      let S = await state();
      expect(S.xp).toBe(before);
      expect(S.moods.map((m) => m.at)).toEqual([NOW - 24 * 60 * MIN, NOW + 30 * MIN]);
      expect(S.log.find((e) => e.t === "mood" && e.at === NOW + 30 * MIN)).toMatchObject({ xp: 5 });

      expect((await tool("delete_mood", { id: NOW - 24 * 60 * MIN })).text).toBe(
        "Deleted the 2026-10-21 check-in (mood 7/10). -5 XP.",
      );
      S = await state();
      expect(S.xp).toBe(before - 5);
      expect((await tool("delete_mood", { id: NOW })).isError).toBe(true);
    });

    it("advertises delete_mood as destructive and list_moods as read-only", async () => {
      const tools = TOOLS as readonly { name: string; annotations?: object }[];
      expect(tools.find((t) => t.name === "delete_mood")?.annotations).toEqual({ destructiveHint: true });
      expect(tools.find((t) => t.name === "list_moods")?.annotations).toEqual({ readOnlyHint: true });
    });
  });

  it("get_summary reports the week", async () => {
    await tool("complete_quest", { id: 2 });
    await tool("log_mood", { value: 6, note: "coffee helped", energy: 4 });
    const { text } = await tool("get_summary", { days: 3 });
    expect(text).toContain("Level 1 (25 XP total, 25/50 to next) · current streak 1 day");
    expect(text).toContain("1 quests completed, 25 XP earned · by area: Career 1");
    expect(text).toContain('  2026-10-22: 1 quest · mood 6/10 · Energy: Good ("coffee helped")');
    expect(text).toContain("  2026-10-20: 0 quests");
  });

  it("explains what to do when the account has no data", async () => {
    const r = await rpc("tools/call", { name: "list_quests", arguments: {} }, { as: "nobody" });
    expect(r.result).toMatchObject({ isError: true });
    expect(r.result.content[0].text).toMatch(/turn on sync/);
  });
});

describe("get_summary for a calendar period", () => {
  const done = (day: string, name: string, g: string, xp: number, id = 99) => ({
    t: "quest" as const,
    at: Date.parse(`${day}T15:00:00Z`),
    day,
    id,
    name,
    g,
    xp,
  });

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM users").run();
    userId = await seedUser(
      env.DB,
      emptyState({
        quests: [quest(1, { name: "Walk Bash", repeat: "daily", due: "2026-10-22" })],
        log: [
          done("2026-10-22", "Walk Bash", "Pet", 10, 1),
          { t: "badge", at: 0, day: "2026-10-21", name: "Kindling" },
          done("2026-10-20", "Ship the release", "Programming", 30, 50),
          done("2026-10-20", "Walk Bash", "Pet", 10, 1),
          done("2026-10-19", "Tidy desk", "Home", 5, 51), // Monday: the first day of this week
          done("2026-10-18", "Sunday's one", "Home", 15, 52), // the week before
          done("2026-09-30", "September's one", "Art", 25, 53),
        ],
        days: ["2026-09-30", "2026-10-18", "2026-10-19", "2026-10-20", "2026-10-22"],
        inv: [{ rar: "common", n: "Pebble", d: "", at: Date.parse("2026-10-20T15:00:00Z") }],
      }),
    );
  });

  it("this week runs from Monday, and names the wins apart from the routines", async () => {
    const { text, isError } = await tool("get_summary", { period: "week" });
    expect(isError).toBe(false);
    expect(text).toContain("Today is 2026-10-22. Week of 2026-10-19 to 2026-10-25 (so far):");
    expect(text).toContain("4 quests completed, 55 XP earned · by area: Pet 2, Home 1, Programming 1");
    expect(text).toContain("Most active day: 2026-10-20 (2 quests)");
    expect(text).toContain("Wins, biggest first:\n  Ship the release\n  Tidy desk\n");
    expect(text).toContain("Routines kept up: Walk Bash (2 times)");
    expect(text).toContain("Badges earned: Kindling");
    expect(text).toContain("Loot found: 1");
    expect(text).toContain("Comebacks: 1");
    expect(text).not.toContain("Sunday's one");
  });

  it("gives each win its own line, commas and all, and says how many it left out", async () => {
    const wins = Array.from({ length: 27 }, (_, i) => ({ name: `Fixed a, b and c #${String(i)}`, done: true, xp: 50 }));
    await tool("add_quests", { quests: wins.slice(0, 25) });
    await tool("add_quests", { quests: wins.slice(25) });
    const { text } = await tool("get_summary", { period: "day" });
    expect(text.split("\n").filter((l) => /^ {2}Fixed a, b and c #\d+$/.test(l))).toHaveLength(25);
    expect(text).toContain("\n  and 2 more\n");
  });

  it("gives each of the user's notes its own line", async () => {
    const S = await state();
    S.notes = ["One, two", "Three"].map((text, i) => ({ at: i, day: "2026-10-22", text }));
    await env.DB.prepare("UPDATE users SET state = ?").bind(JSON.stringify(S)).run();
    const { text } = await tool("get_summary", { period: "day" });
    expect(text).toContain('The user\'s own notes:\n  "One, two"\n  "Three"');
  });

  it("back steps to earlier periods, across the month end", async () => {
    expect((await tool("get_summary", { period: "week", back: 1 })).text).toContain(
      "Week of 2026-10-12 to 2026-10-18:",
    );
    const { text } = await tool("get_summary", { period: "month", back: 1 });
    expect(text).toContain("Month of 2026-09-01 to 2026-09-30:");
    expect(text).toContain("1 quest completed, 25 XP earned · by area: Art 1");
    expect((await tool("get_summary", { period: "day", back: 2 })).text).toContain("Day 2026-10-20:");
  });

  it("takes back as text too, which an app holding the tool's old description sends", async () => {
    const asNumber = await tool("get_summary", { period: "month", back: 1 });
    expect(await tool("get_summary", { period: "month", back: "1" })).toEqual(asNumber);
    expect(asNumber.isError).toBe(false);
  });

  it("sums up a year and all time, and says when the record began", async () => {
    const year = (await tool("get_summary", { period: "year" })).text;
    expect(year).toContain("Year 2026-01-01 to 2026-12-31 (so far; the record starts 2026-09-30):");
    expect(year).toContain("6 quests completed, 95 XP earned");
    const all = (await tool("get_summary", { period: "all", back: 0 })).text;
    expect(all).toContain("All time, 2026-09-30 to 2026-10-22 (so far; the record starts 2026-09-30):");
    expect((await tool("get_summary", { period: "year", back: 1 })).text).toContain("Nothing in the record");
  });

  it("uses the user's time zone for today", async () => {
    vi.setSystemTime(Date.parse("2026-11-01T04:30:00Z")); // still 11:30 p.m. on Oct 31 in Chicago
    expect((await tool("get_summary", { period: "month" })).text).toContain("Month of 2026-10-01 to 2026-10-31");
  });

  it("an empty period says so, without a row of zeros", async () => {
    const { text } = await tool("get_summary", { period: "month", back: 3 });
    expect(text).toContain("Nothing in the record for this time.");
    expect(text).not.toMatch(/\b0 (quests|XP)/);
  });

  it("gives the mood range from the check-ins it can read", async () => {
    await tool("log_mood", { value: 4 });
    await tool("log_mood", { value: 7, note: "better after lunch" });
    const { text } = await tool("get_summary", { period: "day" });
    expect(text).toContain("Mood: 4 to 7 out of 10, average 5.5, from 2 check-ins");
    expect(text).toContain('2026-10-22: 7/10 ("better after lunch")');
  });

  it("with check-ins sealed, says they're missing rather than that there were none", async () => {
    const S = await state();
    await env.DB.prepare("DELETE FROM users").run();
    userId = await seedUser(env.DB, { ...S, vault: "c2VhbGVk" } as State);
    for (const back of [0, 3])
      expect((await tool("get_summary", { period: "month", back })).text).toContain("end-to-end encrypted");
  });

  it.each([
    [{ period: "decade" }, "period must be one of: day, week, month, year, all"],
    [{ period: "all", back: 1 }, "back doesn't go with all"],
    [{ period: "week", back: -1 }, "back must be a whole number from 0 to 120"],
    [{ period: "week", back: 1.5 }, "back must be a whole number from 0 to 120"],
    [{ period: "week", back: "soon" }, "back must be a whole number from 0 to 120"],
    [{ period: "week", back: "" }, "back must be a whole number from 0 to 120"],
    [{ period: "week", back: "121" }, "back must be a whole number from 0 to 120"],
    [{ period: "week", back: null }, "back must be a whole number from 0 to 120"],
    [{ back: 1 }, "back needs a period"],
    [{ period: "week", days: 7 }, "Use either period or days, not both"],
  ])("explains bad input %j", async (args, message) => {
    const { text, isError } = await tool("get_summary", args);
    expect(isError).toBe(true);
    expect(text).toContain(message);
  });

  it("without a period it still covers the last N days", async () => {
    expect((await tool("get_summary")).text).toContain("Last 7 days:");
  });
});

describe("with check-ins sealed on the device", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM users").run();
    userId = await seedUser(env.DB, {
      ...emptyState({ quests: [quest(1, { name: "Walk Bash" })] }),
      vault: "c2VhbGVk",
    } as State);
  });

  it("logging a check-in keeps the sealed part, and the summary says what Claude can't see", async () => {
    await tool("log_mood", { value: 6, note: "via Claude" });
    const S = (await state()) as State & { vault?: string };
    expect(S.vault).toBe("c2VhbGVk");
    expect(S.moods.map((m) => m.v)).toEqual([6]); // readable only until the app next syncs
    expect((await tool("get_summary", { days: 1 })).text).toContain("end-to-end encrypted on the user's device");
  });

  it("can fix a check-in Claude logged, and explains why sealed ones can't be found", async () => {
    await tool("log_mood", { value: 3 });
    expect((await tool("list_moods")).text).toContain("end-to-end encrypted on the user's device");
    expect((await tool("edit_mood", { id: NOW, value: 4 })).text).toContain("mood 4/10");
    const miss = await tool("delete_mood", { id: 42 });
    expect(miss.isError).toBe(true);
    expect(miss.text).toMatch(/edit or delete the rest in the app/);
    expect(((await state()) as State & { vault?: string }).vault).toBe("c2VhbGVk");
  });
});

describe("the sealed drop box (design note 0005)", () => {
  let keys: { publicKey: JsonWebKey; privateKey: JsonWebKey };
  beforeEach(async () => {
    keys = await makeInboxKeys();
    env = { DB: createD1() };
    userId = await seedUser(env.DB, {
      ...emptyState({ quests: [quest(1)] }),
      inboxKey: keys.publicKey,
      vault: "c2VhbGVk",
    } as State);
  });

  it("log_mood locks the check-in: nothing readable but its time, day and XP, and only a device can open it", async () => {
    const { text } = await tool("log_mood", { value: 3, note: "back pain again", anxiety: 4, tags: ["pain"] });
    expect(text).toBe(
      "Logged mood 3/10 (Rough) · Anxiety: High · Tags: pain: \"back pain again\". +5 XP. It's sealed now: only the user's app can open it, so it can't be listed, changed or deleted from here.",
    );
    const S = await state();
    expect(S.moods).toEqual([]);
    expect(S.log.filter((e) => e.t === "mood")).toEqual([]);
    expect(S.xp).toBe(5);
    expect(S.inbox).toHaveLength(1);
    const raw = JSON.stringify(S);
    for (const secret of ["back pain", "pain", "anxiety", "High"]) expect(raw).not.toContain(secret);
    const { mood, event } = await openInboxItem(keys.privateKey, S.inbox![0]);
    expect(mood).toMatchObject({
      at: NOW,
      day: "2026-10-22",
      v: 3,
      note: "back pain again",
      anxiety: 4,
      tags: ["pain"],
      via: "claude",
    });
    expect(event).toMatchObject({ t: "mood", at: NOW, v: 3, xp: 5, via: "claude" });
  });

  it("gives XP for the first check-in of the day only, counting locked ones", async () => {
    await tool("log_mood", { value: 4 });
    vi.setSystemTime(NOW + 60_000);
    expect((await tool("log_mood", { value: 6 })).text).not.toContain("XP");
    const S = await state();
    expect(S.xp).toBe(5);
    expect(S.inbox?.map((i) => i.xp)).toEqual([5, 0]);
  });

  it("list_moods and get_summary say locked check-ins are there without showing them", async () => {
    await tool("log_mood", { value: 4, note: "secret" });
    const list = (await tool("list_moods")).text;
    expect(list).not.toContain("secret");
    expect(list).toContain("1 check-in logged through Claude is sealed until the app opens it.");
  });

  it("explains sealing truthfully: with a drop box, nothing Claude logs shows here, and edits happen in the app", async () => {
    const sealedLine =
      "(Check-ins, notes and moments are end-to-end encrypted on the user's device. Check-ins logged through Claude are sealed as soon as they're logged, so none show here.)";
    expect((await tool("list_moods")).text).toContain(
      "(Check-ins are end-to-end encrypted on the user's device. Ones logged through Claude are sealed as soon as they're logged, so none show here.)",
    );
    expect((await tool("list_moods")).text).not.toContain("since the app last synced");
    expect((await tool("get_summary")).text).toContain(sealedLine);
    const missing = await tool("edit_mood", { id: 123, value: 5 });
    expect(missing.isError).toBe(true);
    expect(missing.text).toBe(
      "No check-in with id 123. Use list_moods to see ids. Check-ins are end-to-end encrypted, and ones logged through Claude are sealed as soon as they're logged, so none can be changed here; the user can edit or delete them in the app (Journey).",
    );
  });

  it("without a drop-box key (an older app version), it logs as before", async () => {
    env = { DB: createD1() };
    userId = await seedUser(env.DB, emptyState({ quests: [quest(1)] }));
    const { text } = await tool("log_mood", { value: 5 });
    expect(text).toBe(`Logged mood 5/10 (Meh). +5 XP. (id ${NOW})`);
    expect((await state()).moods).toHaveLength(1);
  });
});
