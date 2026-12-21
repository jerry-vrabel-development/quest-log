import { describe, expect, it } from "vitest";
import {
  MAX_TIMES,
  cleanMeds,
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
