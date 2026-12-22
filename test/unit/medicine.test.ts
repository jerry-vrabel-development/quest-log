import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_TIMES,
  MED_XP,
  ago,
  cleanMeds,
  dueNow,
  medSummary,
  medXpByDay,
  lastTaken,
  logDose,
  undoDose,
  describeMedicine,
  medCheck,
  saveMedicine,
  setActive,
  type MedInput,
  type MedLog,
} from "../../src/core/medicine";
import { upgradeState } from "../../src/core/state";

const aspirin: MedInput = {
  name: "Aspirin",
  dose: "2 tablets",
  kind: "asNeeded",
  times: [],
  repeat: "daily",
  note: "",
};
const pill: MedInput = {
  name: " Lisinopril ",
  dose: "10 mg",
  kind: "scheduled",
  times: ["20:00", "08:00", "08:00"],
  repeat: "daily",
  note: "with food",
};

describe("medCheck", () => {
  it("accepts a medicine with a name, and a schedule with at least one time", () => {
    expect(medCheck(aspirin)).toBeNull();
    expect(medCheck(pill)).toBeNull();
  });

  it("says what's missing, in words", () => {
    expect(medCheck({ ...aspirin, name: "   " })).toBe("Give it a name.");
    expect(medCheck({ ...pill, times: [] })).toBe("Add at least one time for a scheduled medicine.");
    expect(medCheck({ ...pill, times: ["8am"] })).toBe("Times look like 08:00.");
    expect(medCheck({ ...pill, times: ["01:00", "02:00", "03:00", "04:00", "05:00"] })).toBe(
      `Up to ${String(MAX_TIMES)} times a day.`,
    );
    expect(medCheck({ ...aspirin, name: "x".repeat(81) })).toBe("Keep the name to 80 characters.");
  });
});

describe("saveMedicine", () => {
  it("adds a medicine, tidied: trimmed, times sorted and unique, no schedule for as-needed", () => {
    let m = saveMedicine(undefined, pill, "2026-12-19");
    m = saveMedicine(m, { ...aspirin, times: ["09:00"] }, "2026-12-19");
    expect(m.list).toEqual([
      {
        id: 1,
        name: "Lisinopril",
        dose: "10 mg",
        kind: "scheduled",
        times: ["08:00", "20:00"],
        repeat: "daily",
        note: "with food",
        active: true,
        since: "2026-12-19",
      },
      { id: 2, name: "Aspirin", dose: "2 tablets", kind: "asNeeded", active: true, since: "2026-12-19" },
    ]);
    expect(m.on).toBe(true);
    expect(m.doses).toEqual([]);
  });

  it("edits one in place, keeping its id and start day", () => {
    const m = saveMedicine(saveMedicine(undefined, pill, "2026-12-01"), aspirin, "2026-12-02");
    const edited = saveMedicine(m, { ...pill, dose: "20 mg" }, "2026-12-19", 1);
    expect(edited.list[0]).toMatchObject({ id: 1, dose: "20 mg", since: "2026-12-01" });
    expect(edited.list[1]).toMatchObject({ id: 2, name: "Aspirin" });
  });

  it("refuses what medCheck refuses", () => {
    expect(() => saveMedicine(undefined, { ...aspirin, name: "" }, "2026-12-19")).toThrow("Give it a name.");
  });
});

describe("setActive", () => {
  it("stops a medicine and starts it again; stopped ones stay on the list", () => {
    const m = saveMedicine(undefined, aspirin, "2026-12-19");
    expect(setActive(m, 1, false).list[0]?.active).toBe(false);
    expect(setActive(setActive(m, 1, false), 1, true).list[0]?.active).toBe(true);
  });
});

describe("describeMedicine", () => {
  it("says the dose and the schedule in words", () => {
    const m = saveMedicine(saveMedicine(undefined, pill, "2026-12-19"), aspirin, "2026-12-19");
    expect(m.list.map(describeMedicine)).toEqual(["10 mg · 8:00 AM and 8:00 PM, every day", "2 tablets · as needed"]);
    const weekdays = saveMedicine(undefined, { ...pill, dose: "", times: ["12:30"], repeat: "weekdays" }, "2026-12-19");
    expect(describeMedicine(weekdays.list[0])).toBe("12:30 PM, weekdays");
  });
});

describe("cleanMeds", () => {
  it("keeps a good log as it is", () => {
    const m: MedLog = saveMedicine(undefined, pill, "2026-12-19");
    expect(cleanMeds(JSON.parse(JSON.stringify(m)))).toEqual(m);
  });

  it("drops anything malformed rather than crashing", () => {
    expect(cleanMeds(null)).toBeUndefined();
    expect(cleanMeds("nope")).toBeUndefined();
    const out = cleanMeds({
      on: true,
      nextId: 5,
      list: [{ id: 1, name: "Ok", kind: "asNeeded", active: true, since: "2026-12-19" }, { id: "x" }],
      doses: "bad",
    });
    expect(out?.list).toHaveLength(1);
    expect(out?.doses).toEqual([]);
    expect(out?.nextId).toBe(5);
  });
});

describe("loading a saved state", () => {
  it("keeps the medicine log, and drops one that's broken", () => {
    const meds = saveMedicine(undefined, aspirin, "2026-12-19");
    expect(upgradeState({ quests: [], meds: JSON.parse(JSON.stringify(meds)) }).meds).toEqual(meds);
    expect(upgradeState({ quests: [], meds: "junk" }).meds).toBeUndefined();
    expect(upgradeState({ quests: [] }).meds).toBeUndefined();
  });
});

describe("doses (part 2)", () => {
  // 2026-12-21 is a Monday.
  const mon = "2026-12-21";
  const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00`);
  const meds = saveMedicine(
    saveMedicine(undefined, { ...pill, times: ["08:00", "20:00"] }, "2026-12-01"),
    aspirin,
    "2026-12-01",
  );

  describe("dueNow", () => {
    it("lists scheduled times that have come today and aren't logged yet, earliest first", () => {
      expect(dueNow(meds, mon, "07:59")).toEqual([]);
      expect(dueNow(meds, mon, "08:00").map((d) => [d.med.name, d.slot])).toEqual([["Lisinopril", "08:00"]]);
      expect(dueNow(meds, mon, "21:00").map((d) => d.slot)).toEqual(["08:00", "20:00"]);
    });

    it("drops a time once it's logged, taken or skipped", () => {
      const m = logDose(meds, { medId: 1, slot: "08:00", status: "skipped", at: at(mon, "08:30"), day: mon }).meds;
      expect(dueNow(m, mon, "21:00").map((d) => d.slot)).toEqual(["20:00"]);
    });

    it("never lists as-needed or stopped medicines, or anything when the log is off", () => {
      expect(dueNow(setActive(meds, 1, false), mon, "23:00")).toEqual([]);
      expect(dueNow({ ...meds, on: false }, mon, "23:00")).toEqual([]);
      expect(dueNow(undefined, mon, "23:00")).toEqual([]);
    });

    it("follows the schedule: weekdays skip the weekend, weekly keeps the day it started", () => {
      const wk = saveMedicine(undefined, { ...pill, repeat: "weekdays", times: ["09:00"] }, "2026-12-01");
      expect(dueNow(wk, "2026-12-26", "23:00")).toEqual([]); // Saturday
      expect(dueNow(wk, mon, "23:00")).toHaveLength(1);
      const weekly = saveMedicine(undefined, { ...pill, repeat: "weekly", times: ["09:00"] }, "2026-12-14"); // a Monday
      expect(dueNow(weekly, mon, "23:00")).toHaveLength(1);
      expect(dueNow(weekly, "2026-12-22", "23:00")).toEqual([]);
    });

    it("doesn't list days before the medicine was added", () => {
      const fresh = saveMedicine(undefined, { ...pill, times: ["08:00"] }, "2026-12-22");
      expect(dueNow(fresh, mon, "23:00")).toEqual([]);
    });
  });

  describe("logDose", () => {
    it(`gives ${String(MED_XP)} XP for a prescribed dose taken, once per scheduled time`, () => {
      const first = logDose(meds, { medId: 1, slot: "08:00", status: "taken", at: at(mon, "08:05"), day: mon });
      expect(first.xp).toBe(MED_XP);
      expect(first.meds.doses[0]).toMatchObject({ medId: 1, slot: "08:00", status: "taken", xp: MED_XP });
      const again = logDose(first.meds, { medId: 1, slot: "08:00", status: "taken", at: at(mon, "08:06"), day: mon });
      expect(again.xp).toBe(0);
      expect(again.meds.doses).toHaveLength(1);
    });

    it("gives nothing for skipping, for as-needed doses, or for a time that isn't on the schedule", () => {
      expect(logDose(meds, { medId: 1, slot: "08:00", status: "skipped", at: at(mon, "08:05"), day: mon }).xp).toBe(0);
      const a1 = logDose(meds, { medId: 2, status: "taken", at: at(mon, "10:00"), day: mon });
      const a2 = logDose(a1.meds, { medId: 2, status: "taken", at: at(mon, "14:00"), day: mon });
      expect([a1.xp, a2.xp]).toEqual([0, 0]);
      expect(a2.meds.doses).toHaveLength(2); // as-needed doses are each their own entry
      expect(logDose(meds, { medId: 1, slot: "12:00", status: "taken", at: at(mon, "12:00"), day: mon }).xp).toBe(0);
    });

    it("a skipped time can still be logged as taken later, and earns its XP then", () => {
      const skipped = logDose(meds, { medId: 1, slot: "08:00", status: "skipped", at: at(mon, "08:05"), day: mon });
      const taken = logDose(skipped.meds, { medId: 1, slot: "08:00", status: "taken", at: at(mon, "09:00"), day: mon });
      expect(taken.xp).toBe(MED_XP);
      expect(taken.meds.doses).toHaveLength(1);
      expect(taken.meds.doses[0]?.status).toBe("taken");
    });

    it("refuses a medicine that isn't on the list", () => {
      expect(() => logDose(meds, { medId: 99, status: "taken", at: at(mon, "08:00"), day: mon })).toThrow();
    });
  });

  describe("undoDose", () => {
    it("removes the dose and gives back exactly the XP it earned", () => {
      const done = logDose(meds, { medId: 1, slot: "08:00", status: "taken", at: at(mon, "08:05"), day: mon });
      const undone = undoDose(done.meds, at(mon, "08:05"), 1);
      expect(undone.xp).toBe(-MED_XP);
      expect(undone.meds.doses).toEqual([]);
      expect(dueNow(undone.meds, mon, "09:00").map((d) => d.slot)).toEqual(["08:00"]);
      expect(undoDose(meds, 1, 1).xp).toBe(0); // nothing there: nothing changes
    });
  });

  describe("lastTaken", () => {
    it("is the latest taken dose of that medicine, skips ignored", () => {
      let m = logDose(meds, { medId: 2, status: "taken", at: at(mon, "10:00"), day: mon }).meds;
      m = logDose(m, { medId: 2, status: "taken", at: at(mon, "14:00"), day: mon }).meds;
      m = logDose(m, { medId: 1, slot: "20:00", status: "skipped", at: at(mon, "20:10"), day: mon }).meds;
      expect(lastTaken(m, 2)?.at).toBe(at(mon, "14:00"));
      expect(lastTaken(m, 1)).toBeUndefined();
    });
  });

  it("a dose keeps its XP through cleaning, so undo stays exact after a reload", () => {
    const done = logDose(meds, { medId: 1, slot: "08:00", status: "taken", at: at(mon, "08:05"), day: mon });
    expect(cleanMeds(JSON.parse(JSON.stringify(done.meds)))?.doses[0]?.xp).toBe(MED_XP);
  });
});

describe("dose XP can't be gamed", () => {
  const meds = saveMedicine(
    saveMedicine(undefined, { ...pill, times: ["08:00", "20:00"] }, "2026-12-01"),
    aspirin,
    "2026-12-01",
  );

  it("changing a taken dose to skipped gives its XP back", () => {
    const day = "2026-12-21";
    const taken = logDose(meds, { medId: 1, slot: "08:00", status: "taken", at: 1, day });
    const skipped = logDose(taken.meds, { medId: 1, slot: "08:00", status: "skipped", at: 2, day });
    expect(taken.xp + skipped.xp).toBe(0);
    expect(skipped.meds.doses[0]?.xp).toBeUndefined();
  });

  it("whatever is logged, skipped or undone, XP given equals XP held, at most 5 per scheduled time", async () => {
    const op = fc.record({
      kind: fc.constantFrom("log", "log", "undo"),
      medId: fc.constantFrom(1, 2),
      slot: fc.constantFrom("08:00", "20:00", "12:00", undefined),
      status: fc.constantFrom("taken" as const, "skipped" as const),
      day: fc.constantFrom("2026-12-21", "2026-12-22"),
      pick: fc.nat(),
    });
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops) => {
        let m = meds;
        let given = 0;
        let clock = 1;
        for (const o of ops) {
          if (o.kind === "undo") {
            const d = m.doses.at(o.pick % Math.max(1, m.doses.length));
            if (!d) continue;
            const r = undoDose(m, d.at, d.medId);
            m = r.meds;
            given += r.xp;
          } else {
            const r = logDose(m, { medId: o.medId, slot: o.slot, status: o.status, at: clock++, day: o.day });
            m = r.meds;
            given += r.xp;
          }
        }
        const held = m.doses.reduce((sum, d) => sum + (d.xp ?? 0), 0);
        expect(given).toBe(held);
        const perSlot = new Map<string, number>();
        for (const d of m.doses) {
          if (d.xp) {
            expect(d.medId).toBe(1); // only the prescribed one
            expect(d.status).toBe("taken");
            const k = `${d.day} ${String(d.slot)}`;
            perSlot.set(k, (perSlot.get(k) ?? 0) + d.xp);
          }
        }
        for (const v of perSlot.values()) expect(v).toBeLessThanOrEqual(MED_XP);
      }),
    );
  });
});

describe("ago", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const min = 60_000;
  it("says how long ago, in words", () => {
    expect(ago(now, now - 30_000)).toBe("just now");
    expect(ago(now, now - min)).toBe("1 minute ago");
    expect(ago(now, now - 45 * min)).toBe("45 minutes ago");
    expect(ago(now, now - 60 * min)).toBe("1 hour ago");
    expect(ago(now, now - 3 * 60 * min - 20 * min)).toBe("3 hours ago");
    expect(ago(now, now - 30 * 60 * min)).toBe("1 day ago");
    expect(ago(now, now - 5 * 24 * 60 * min)).toBe("5 days ago");
  });
});

describe("medSummary (part 4): the last 30 days in words, never a grade", () => {
  const today = "2026-12-21"; // Monday
  const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00`);
  const base = saveMedicine(
    saveMedicine(undefined, { ...pill, times: ["08:00", "20:00"] }, "2026-12-19"),
    aspirin,
    "2026-12-01",
  );
  const take = (
    m: MedLog,
    medId: number,
    day: string,
    slot: string | undefined,
    status: "taken" | "skipped" = "taken",
  ) => logDose(m, { medId, slot, status, at: at(day, slot ?? "12:00"), day }).meds;

  it("counts scheduled times that have come, taken, skipped and not logged", () => {
    let m = take(base, 1, "2026-12-19", "08:00");
    m = take(m, 1, "2026-12-19", "20:00", "skipped");
    m = take(m, 1, "2026-12-20", "08:00");
    m = take(m, 1, "2026-12-21", "08:00");
    // Dec 19, 20 (2 each) and Dec 21 08:00 have come by 09:00 today: 5 times.
    const lines = medSummary(m, today, "09:00");
    expect(lines.find((l) => l.med.id === 1)?.text).toBe("Taken 3 of 5 scheduled times · 1 skipped · 1 not logged");
  });

  it("as-needed: how many times, on how many days", () => {
    let m = take(base, 2, "2026-12-10", undefined);
    m = take(m, 2, "2026-12-10", undefined);
    m = take(m, 2, "2026-12-15", undefined);
    expect(medSummary(m, today, "09:00").find((l) => l.med.id === 2)?.text).toBe("Taken 3 times on 2 days");
    expect(medSummary(base, today, "09:00").find((l) => l.med.id === 2)?.text).toBe("Not taken in the last 30 days");
  });

  it("leaves out doses older than 30 days", () => {
    const m = take(base, 2, "2026-11-01", undefined);
    expect(medSummary(m, today, "09:00").find((l) => l.med.id === 2)?.text).toBe("Not taken in the last 30 days");
  });

  it("a stopped medicine shows only what was logged, never 'not logged' (it has no stop date)", () => {
    const m = setActive(take(base, 1, "2026-12-19", "08:00"), 1, false);
    expect(medSummary(m, today, "09:00").find((l) => l.med.id === 1)?.text).toBe("Taken 1 time · stopped");
    expect(medSummary(setActive(base, 1, false), today, "09:00").find((l) => l.med.id === 1)).toBeUndefined();
  });

  it("is empty with the log off", () => {
    expect(medSummary({ ...base, on: false }, today, "09:00")).toEqual([]);
    expect(medSummary(undefined, today, "09:00")).toEqual([]);
  });
});

describe("medXpByDay (part 4)", () => {
  it("adds up the XP each day's doses earned", () => {
    const m0 = saveMedicine(undefined, { ...pill, times: ["08:00", "20:00"] }, "2026-12-01");
    let m = logDose(m0, { medId: 1, slot: "08:00", status: "taken", at: 1, day: "2026-12-20" }).meds;
    m = logDose(m, { medId: 1, slot: "20:00", status: "taken", at: 2, day: "2026-12-20" }).meds;
    m = logDose(m, { medId: 1, slot: "08:00", status: "skipped", at: 3, day: "2026-12-21" }).meds;
    expect(medXpByDay(m)).toEqual(new Map([["2026-12-20", 2 * MED_XP]]));
    expect(medXpByDay(undefined)).toEqual(new Map());
  });
});
