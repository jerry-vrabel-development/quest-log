import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { saveMedicine, withReminders } from "../../src/core/medicine";
import { addNote } from "../../src/core/memories";
import { addMoment } from "../../src/core/moments";
import { isPrivateBundle, mergeState, splitState } from "../../src/core/privacy";
import { completeQuest, recordMood } from "../../src/core/rules";
import type { State } from "../../src/core/types";
import { emptyState, quest } from "../helpers/fixtures";

const day = "2026-10-26";
function life(): State {
  const S = emptyState({ quests: [quest(1, { name: "Walk Bash", g: "Bash" })] });
  recordMood(S, 3, "slept on the beach", { today: day, now: 1 }, { anxiety: 4, sleep: "6 hours" });
  completeQuest(S, S.quests[0] ?? quest(1), { today: day, now: 2 });
  addNote(S, "You've come back before.", { today: day, now: 3 });
  addMoment(S, { id: "m1", at: 4, day, kind: "photo", caption: "Bash at the lake" });
  S.memSeen = ["note:3"];
  return S;
}

describe("what sync shares with the server", () => {
  it("keeps check-ins, notes, moments and their words out of the shared part", () => {
    const { shared } = splitState(life());
    const text = JSON.stringify(shared);
    for (const secret of ["slept on the beach", "6 hours", "You've come back", "Bash at the lake", "anxiety"])
      expect(text).not.toContain(secret);
    expect(shared.moods).toEqual([]);
    expect(shared.log.every((e) => e.t !== "mood")).toBe(true);
  });

  it("keeps what reminders and the Claude connector need", () => {
    const { shared } = splitState(life());
    expect(shared.quests.map((q) => q.name)).toEqual(["Walk Bash"]);
    expect(shared.log.some((e) => e.t === "quest" && e.name === "Walk Bash")).toBe(true);
    expect(shared.xp).toBe(life().xp);
  });

  it("puts everything back together exactly", () => {
    const S = life();
    const { shared, secret } = splitState(S);
    expect(mergeState(shared, JSON.parse(JSON.stringify(secret)) as typeof secret)).toEqual(S);
  });

  it("keeps a check-in Claude logged on the server since the last sync", () => {
    const S = life();
    const { shared, secret } = splitState(S);
    recordMood(shared, 6, "via Claude", { today: day, now: 10, via: "claude" }); // the server's copy
    const merged = mergeState(shared, secret);
    expect(merged.moods.map((m) => m.v)).toEqual([3, 6]);
    expect(merged.log.filter((e) => e.t === "mood").map((e) => e.at)).toEqual([10, 1]);
    // and the next sync seals it too
    expect(JSON.stringify(splitState(merged).shared)).not.toContain("via Claude");
  });

  it("keeps every quest and badge that share a moment, like wins Claude logs together", () => {
    const S = life();
    const { shared, secret } = splitState(S);
    const now = { today: day, now: 10 }; // one call, so one time for all of them
    for (const id of [2, 3, 4])
      completeQuest(shared, quest(id, { name: `Win ${String(id)}` }), { ...now, via: "claude" });
    for (const name of ["Kindling", "Thaw"]) shared.log.unshift({ t: "badge", at: 10, day, name });
    const names = (log: State["log"]) => log.flatMap((e) => (e.t === "quest" || e.t === "badge" ? [e.name] : []));
    const merged = mergeState(shared, secret);
    expect(names(merged.log)).toEqual(["Thaw", "Kindling", "Win 4", "Win 3", "Win 2", "Walk Bash"]);
    expect(merged.log.filter((e) => e.t === "mood")).toHaveLength(1);
  });

  it("leaves an older, unsealed save as it is", () => {
    const S = life();
    expect(mergeState(S, null)).toEqual(S);
  });

  it("only trusts a sealed part with the right shape", () => {
    expect(isPrivateBundle(splitState(life()).secret)).toBe(true);
    expect(isPrivateBundle({ v: 1, moods: [] })).toBe(false);
    expect(isPrivateBundle(null)).toBe(false);
  });
});

describe("sealed check-in XP of rolled-up months (PR 6)", () => {
  it("goes into the sealed half, never the shared one, and comes back on merge", () => {
    const S = emptyState({ checkinXp: { "2025-01-15": 5 } });
    const { shared, secret } = splitState(S);
    expect(JSON.stringify(shared)).not.toContain("2025-01-15");
    expect(secret.checkinXp).toEqual({ "2025-01-15": 5 });
    expect(mergeState(shared, secret).checkinXp).toEqual({ "2025-01-15": 5 });
  });
});

describe("the medicine log (design note 0003)", () => {
  const meds = saveMedicine(
    undefined,
    { name: "Lisinopril", dose: "10 mg", kind: "scheduled", times: ["08:00"], repeat: "daily", note: "with food" },
    day,
  );

  it("is sealed whole, even whether it's turned on, and comes back on merge", () => {
    const S = emptyState({ meds });
    const { shared, secret } = splitState(S);
    const text = JSON.stringify(shared);
    for (const secretWord of ["Lisinopril", "10 mg", "with food", "meds"]) expect(text).not.toContain(secretWord);
    expect(secret.meds).toEqual(meds);
    expect(mergeState(shared, secret).meds).toEqual(meds);
  });

  it("never leaves the shared part, whatever the names say", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 3, maxLength: 30 }).filter((s) => /\w{3}/.test(s)),
        fc.string({ maxLength: 20 }),
        (name, dose) => {
          const marked = `${name}#rx`;
          const S = emptyState({
            meds: saveMedicine(
              undefined,
              { name: marked, dose, kind: "asNeeded", times: [], repeat: "daily", note: "" },
              day,
            ),
          });
          expect(JSON.stringify(splitState(S).shared)).not.toContain("#rx");
        },
      ),
    );
  });
});

describe("private reminders (design note 0003, part 3)", () => {
  it("the readable half has the reminder times and nothing else about the medicine", () => {
    const meds = saveMedicine(
      undefined,
      {
        name: "Lisinopril",
        dose: "10 mg",
        kind: "scheduled",
        times: ["08:00"],
        repeat: "daily",
        note: "",
        remind: true,
      },
      day,
    );
    let n = 0;
    const r = withReminders(meds, () => `id${String(++n)}`);
    const S = emptyState({ meds: r.meds, privateReminders: r.privateReminders });
    const { shared, secret } = splitState(S);
    expect(shared.privateReminders).toEqual([{ id: "id1", time: "08:00", repeat: "daily" }]);
    const text = JSON.stringify(shared);
    for (const word of ["Lisinopril", "10 mg", "reminderIds", "1@08:00"]) expect(text).not.toContain(word);
    expect(secret.meds?.reminderIds).toEqual({ "1@08:00": "id1" });
    expect(mergeState(shared, secret).privateReminders).toEqual(r.privateReminders);
  });
});
