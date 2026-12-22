import { describe, expect, it } from "vitest";
import { saveMedicine, setActive, withReminders, type MedInput } from "../../src/core/medicine";
import {
  PRIVATE_BODY,
  PRIVATE_GRACE_MS,
  PRIVATE_TITLE,
  cleanPrivateReminders,
  duePrivateReminders,
} from "../../src/core/privateReminders";

const TZ = "America/Chicago";
// 2026-12-21 is a Monday; Chicago is UTC-6 in December.
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00-06:00`);
const pill: MedInput = {
  name: "Lisinopril",
  dose: "10 mg",
  kind: "scheduled",
  times: ["08:00", "20:00"],
  repeat: "daily",
  note: "",
  remind: true,
};
const ids = () => {
  let n = 0;
  return () => `r${String(++n)}`;
};

describe("withReminders: medicines become nameless reminders", () => {
  it("gives each scheduled time a random id, with nothing from the medicine but the time", () => {
    const meds = saveMedicine(undefined, pill, "2026-12-01");
    const out = withReminders(meds, ids());
    expect(out.privateReminders).toEqual([
      { id: "r1", time: "08:00", repeat: "daily" },
      { id: "r2", time: "20:00", repeat: "daily" },
    ]);
    const text = JSON.stringify(out.privateReminders);
    for (const secret of ["Lisinopril", "10 mg", '"1@']) expect(text).not.toContain(secret);
  });

  it("keeps the same ids when nothing about the times changed", () => {
    const meds = saveMedicine(undefined, pill, "2026-12-01");
    const first = withReminders(meds, ids());
    const again = withReminders(first.meds, () => "new");
    expect(again.privateReminders.map((r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("leaves out as-needed medicines, ones with reminders off, stopped ones, and everything when the log is off", () => {
    let meds = saveMedicine(undefined, { ...pill, remind: false }, "2026-12-01");
    meds = saveMedicine(meds, { ...pill, kind: "asNeeded", times: [] }, "2026-12-01");
    expect(withReminders(meds, ids()).privateReminders).toEqual([]);
    const on = saveMedicine(undefined, pill, "2026-12-01");
    expect(withReminders(setActive(on, 1, false), ids()).privateReminders).toEqual([]);
    expect(withReminders({ ...on, on: false }, ids()).privateReminders).toEqual([]);
    expect(withReminders(undefined, ids()).privateReminders).toEqual([]);
  });

  it("weekly keeps the weekday the medicine was added; weekdays stays weekdays", () => {
    const weekly = saveMedicine(undefined, { ...pill, repeat: "weekly", times: ["09:00"] }, "2026-12-14"); // Monday
    expect(withReminders(weekly, ids()).privateReminders).toEqual([
      { id: "r1", time: "09:00", repeat: "weekly", weekday: 1 },
    ]);
    const wk = saveMedicine(undefined, { ...pill, repeat: "weekdays", times: ["09:00"] }, "2026-12-14");
    expect(withReminders(wk, ids()).privateReminders).toEqual([{ id: "r1", time: "09:00", repeat: "weekdays" }]);
  });
});

describe("duePrivateReminders", () => {
  const state = { privateReminders: [{ id: "r1", time: "08:00", repeat: "daily" as const }] };

  it("is due from its time until the grace runs out, with the same text every time", () => {
    expect(duePrivateReminders(state, TZ, at("2026-12-21", "07:59"))).toEqual([]);
    expect(duePrivateReminders(state, TZ, at("2026-12-21", "08:00"))).toEqual([
      { key: "p-r1@2026-12-21", title: PRIVATE_TITLE, body: PRIVATE_BODY },
    ]);
    expect(duePrivateReminders(state, TZ, at("2026-12-21", "08:00") + PRIVATE_GRACE_MS + 1)).toEqual([]);
  });

  it("says nothing about what it's for", () => {
    expect(PRIVATE_TITLE).toBe("Quest Log reminder");
    expect(PRIVATE_BODY).toBe("Open Quest Log to see it.");
  });

  it("follows weekdays and weekly in the person's time zone", () => {
    const wk = { privateReminders: [{ id: "a", time: "09:00", repeat: "weekdays" as const }] };
    expect(duePrivateReminders(wk, TZ, at("2026-12-26", "09:30"))).toEqual([]); // Saturday
    expect(duePrivateReminders(wk, TZ, at("2026-12-21", "09:30"))).toHaveLength(1);
    const weekly = { privateReminders: [{ id: "b", time: "09:00", repeat: "weekly" as const, weekday: 1 }] };
    expect(duePrivateReminders(weekly, TZ, at("2026-12-21", "09:30"))).toHaveLength(1);
    expect(duePrivateReminders(weekly, TZ, at("2026-12-22", "09:30"))).toEqual([]);
  });

  it("a late-evening time is judged by the local day, not UTC's", () => {
    const late = { privateReminders: [{ id: "c", time: "20:00", repeat: "weekdays" as const }] };
    // Friday 8:30 PM in Chicago is already Saturday in UTC.
    expect(duePrivateReminders(late, TZ, at("2026-12-25", "20:30"))).toHaveLength(1);
  });
});

describe("cleanPrivateReminders", () => {
  it("keeps good ones and drops anything malformed", () => {
    expect(
      cleanPrivateReminders([
        { id: "ok", time: "08:00", repeat: "daily" },
        { id: "w", time: "09:00", repeat: "weekly", weekday: 3 },
        { id: "bad-time", time: "8am", repeat: "daily" },
        { id: "", time: "08:00", repeat: "daily" },
        { id: "no-day", time: "08:00", repeat: "weekly" },
        { id: "x", time: "08:00", repeat: "hourly" },
        "junk",
      ]),
    ).toEqual([
      { id: "ok", time: "08:00", repeat: "daily" },
      { id: "w", time: "09:00", repeat: "weekly", weekday: 3 },
    ]);
    expect(cleanPrivateReminders("nope")).toEqual([]);
  });
});
