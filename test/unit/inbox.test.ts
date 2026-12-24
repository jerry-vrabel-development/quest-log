// Design note 0005, part 1: a sealed drop box for check-ins Claude logs. The server can lock one in
// with the public key, and only a device holding the private key (kept in the vault) can open it.
import { describe, expect, it } from "vitest";
import { foldInbox, makeInboxKeys, openInboxItem, sealCheckin, type InboxItem } from "../../src/core/inbox";
import { mergeState, splitState } from "../../src/core/privacy";
import { freshState, upgradeState } from "../../src/core/state";
import * as fc from "fast-check";
import type { LogEvent, Mood, State } from "../../src/core/types";

type MoodEvent = Extract<LogEvent, { t: "mood" }>;
const emptyState = (): State => ({ ...freshState("2026-12-24"), quests: [], log: [], moods: [] });

const at = Date.parse("2026-12-24T15:00:00Z");
const mood: Mood = {
  at,
  day: "2026-12-24",
  v: 3,
  s: 10,
  note: "rough morning, back pain",
  tags: ["pain"],
  via: "claude",
};
const event: MoodEvent = {
  t: "mood",
  at,
  day: "2026-12-24",
  v: 3,
  s: 10,
  note: "rough morning, back pain",
  xp: 5,
  via: "claude",
};

describe("the sealed drop box", () => {
  it("locks a check-in so the item holds only its time, day and XP in the clear", async () => {
    const keys = await makeInboxKeys();
    const item = await sealCheckin(keys.publicKey, mood, event);
    expect(Object.keys(item).sort()).toEqual(["at", "box", "day", "xp"]);
    expect({ at: item.at, day: item.day, xp: item.xp }).toEqual({ at, day: "2026-12-24", xp: 5 });
    const text = JSON.stringify(item);
    for (const secret of ["rough", "back pain", "pain", '"v"', "claude"]) expect(text).not.toContain(secret);
  });

  it("opens again with the private key, exactly as it went in", async () => {
    const keys = await makeInboxKeys();
    const item = await sealCheckin(keys.publicKey, mood, event);
    expect(await openInboxItem(keys.privateKey, item)).toEqual({ mood, event });
  });

  it("won't open with another key, or after the box or its time is changed", async () => {
    const keys = await makeInboxKeys();
    const other = await makeInboxKeys();
    const item = await sealCheckin(keys.publicKey, mood, event);
    await expect(openInboxItem(other.privateKey, item)).rejects.toThrow();
    const flipped = item.box.slice(0, -4) + (item.box.endsWith("AAAA") ? "BBBB" : "AAAA");
    await expect(openInboxItem(keys.privateKey, { ...item, box: flipped })).rejects.toThrow();
    // The time is bound in, so a box can't be moved onto another check-in's time.
    await expect(openInboxItem(keys.privateKey, { ...item, at: item.at + 1 })).rejects.toThrow();
  });

  it("uses a fresh lock each time, so two identical check-ins don't look alike", async () => {
    const keys = await makeInboxKeys();
    const a = await sealCheckin(keys.publicKey, mood, event);
    const b = await sealCheckin(keys.publicKey, mood, event);
    expect(a.box).not.toBe(b.box);
  });
});

describe("folding the drop box into the log on the device", () => {
  it("adds each check-in and its log entry once, and empties the box", async () => {
    const keys = await makeInboxKeys();
    const S = emptyState();
    const second: Mood = { ...mood, at: at + 60_000, v: 6, note: "" };
    S.inbox = [
      await sealCheckin(keys.publicKey, mood, event),
      await sealCheckin(keys.publicKey, second, { ...event, at: second.at, v: 6, note: "", xp: 0 }),
    ];
    const T = await foldInbox(S, keys.privateKey);
    expect(T.moods.map((m) => [m.at, m.v, m.note])).toEqual([
      [at, 3, "rough morning, back pain"],
      [at + 60_000, 6, ""],
    ]);
    expect(T.log.filter((e) => e.t === "mood").map((e) => e.at)).toEqual([at + 60_000, at]);
    expect(T.inbox).toBeUndefined();
    // Folding again changes nothing.
    expect(await foldInbox(T, keys.privateKey)).toEqual(T);
  });

  it("never doubles a check-in the device already has", async () => {
    const keys = await makeInboxKeys();
    const S = emptyState();
    S.moods = [mood];
    S.log = [event];
    S.inbox = [await sealCheckin(keys.publicKey, mood, event)];
    const T = await foldInbox(S, keys.privateKey);
    expect(T.moods).toEqual([mood]);
    expect(T.log).toEqual([event]);
  });

  it("keeps a box it can't open (another key, or damaged), so nothing is lost", async () => {
    const keys = await makeInboxKeys();
    const other = await makeInboxKeys();
    const S = emptyState();
    const theirs = await sealCheckin(other.publicKey, mood, event);
    const broken: InboxItem = { ...(await sealCheckin(keys.publicKey, mood, event)), box: "not base64!" };
    S.inbox = [theirs, broken];
    const T = await foldInbox(S, keys.privateKey);
    expect(T.inbox).toEqual([theirs, broken]);
    expect(T.moods).toEqual([]);
  });
});

describe("sync: the private key is sealed, the public key and the box are not", () => {
  it("splits the private key into the vault, and merges it back", async () => {
    const keys = await makeInboxKeys();
    const S = emptyState();
    S.inboxKey = keys.publicKey;
    S.inboxPrivate = keys.privateKey;
    S.inbox = [await sealCheckin(keys.publicKey, mood, event)];
    const { shared, secret } = splitState(S);
    expect(shared.inboxPrivate).toBeUndefined();
    expect(JSON.stringify(shared)).not.toContain(String(keys.privateKey.d));
    expect(shared.inboxKey).toEqual(keys.publicKey);
    expect(shared.inbox).toEqual(S.inbox);
    expect(secret.inboxPrivate).toEqual(keys.privateKey);
    const back = mergeState(shared, secret);
    expect(back.inboxPrivate).toEqual(keys.privateKey);
    expect(back.inboxKey).toEqual(keys.publicKey);
    expect(back.inbox).toEqual(S.inbox);
  });

  it("the public key holds no private part", async () => {
    const keys = await makeInboxKeys();
    expect(keys.publicKey.d).toBeUndefined();
    expect(keys.privateKey.d).toEqual(expect.any(String));
  });
});

describe("loading a saved state", () => {
  it("keeps good boxes and keys, and drops anything malformed", async () => {
    const keys = await makeInboxKeys();
    const good = await sealCheckin(keys.publicKey, mood, event);
    const saved = {
      ...emptyState(),
      inbox: [good, { at: "x", day: 1 }, null, { ...good, box: 7 }],
      inboxKey: keys.publicKey,
      inboxPrivate: keys.privateKey,
    };
    const S = upgradeState(saved);
    expect(S.inbox).toEqual([good]);
    expect(S.inboxKey).toEqual(keys.publicKey);
    expect(S.inboxPrivate).toEqual(keys.privateKey);
    const bad = upgradeState({ ...emptyState(), inbox: "nope", inboxKey: { kty: "oct" }, inboxPrivate: 5 });
    expect(bad.inbox).toBeUndefined();
    expect(bad.inboxKey).toBeUndefined();
    expect(bad.inboxPrivate).toBeUndefined();
  });
});

describe("for any note, the box never shows it", () => {
  it("holds for random text", async () => {
    const keys = await makeInboxKeys();
    await fc.assert(
      fc.property(fc.string({ minLength: 8, maxLength: 60 }), fc.integer({ min: 1, max: 10 }), async (note, v) => {
        const item = await sealCheckin(keys.publicKey, { ...mood, v, note }, { ...event, v, note });
        const text = JSON.stringify(item);
        return !text.includes(JSON.stringify(note).slice(1, -1));
      }),
      { numRuns: 60 },
    );
  });
});
