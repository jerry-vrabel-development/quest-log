import { describe, expect, it } from "vitest";
import {
  WINS_PER_MONTH,
  checkinXpOf,
  cleanRollups,
  compactMonth,
  dayTotals,
  rollableMonths,
  rollupMonth,
  winsIn,
} from "../../src/core/rollup";
import { buildRecap, hasYear } from "../../src/core/recap";
import { candidates } from "../../src/core/memories";
import { upgradeState } from "../../src/core/state";
import { computeStats } from "../../src/core/stats";
import { summaryFor, type SummaryPeriod } from "../../src/core/summary";
import type { LogEvent, State } from "../../src/core/types";
import { emptyState, quest } from "../helpers/fixtures";

const TODAY = "2027-03-10";
const at = (day: string, h = 12) => Date.parse(`${day}T${String(h).padStart(2, "0")}:00:00Z`);

/** Six months of a varied record: one-offs, a routine, a deleted quest, freezes, badges and check-ins. */
function record(): State {
  const log: LogEvent[] = [];
  const days = [
    "2026-10-03",
    "2026-10-03",
    "2026-10-17",
    "2026-11-02",
    "2026-11-28",
    "2026-12-24",
    "2027-01-05",
    "2027-02-14",
    "2027-03-01",
  ];
  days.forEach((day, i) => {
    log.push({
      t: "quest",
      at: at(day, 9 + (i % 5)),
      day,
      id: 100 + i,
      name: `One-off ${String(i)}`,
      g: i % 2 ? "Home" : "",
      xp: 10 + i,
    });
    log.push({ t: "quest", at: at(day, 15), day, id: 1, name: "Walk", g: "Health", xp: 5 });
    if (i % 3 === 0) log.push({ t: "quest", at: at(day, 16), day, id: 999, name: "Gone now", g: "Home", xp: 15 });
    if (i % 4 === 0) log.push({ t: "freeze", at: at(day, 17), day, xp: 5, step: "Drink water" });
    if (i === 2) log.push({ t: "badge", at: at(day, 18), day, name: "Kindling" });
    log.push({ t: "mood", at: at(day, 8), day, v: i % 2 ? 3 : 7, s: 10, note: "", xp: 5 });
  });
  log.sort((a, b) => b.at - a.at); // the log is newest first
  const moods = log.flatMap((e) => (e.t === "mood" ? [{ at: e.at, day: e.day, v: e.v, s: 10, note: "" }] : []));
  return emptyState({
    log,
    moods,
    quests: [quest(1, { name: "Walk", g: "Health", repeat: "daily", due: TODAY })],
    days: ["2027-03-01", "2027-03-02"],
    xp: log.reduce((s, e) => s + (e.xp ?? 0), 0),
  });
}

/** Rolls up the given months and takes their entries out of the log, as the trimming step will. */
function rolled(S: State, months: string[]): State {
  const out = structuredClone(S);
  out.rollups = Object.fromEntries(months.map((m) => [m, rollupMonth(S, m, TODAY)]));
  out.checkinXp = Object.assign({}, ...months.map((m) => checkinXpOf(S.log, m))) as Record<string, number>;
  out.log = out.log.filter((e) => !months.includes(e.day.slice(0, 7)));
  return out;
}

describe("rollupMonth", () => {
  it("only rolls up a finished month", () => {
    expect(() => rollupMonth(record(), "2027-03", TODAY)).toThrow(RangeError);
    expect(() => rollupMonth(record(), "2027-02", TODAY)).not.toThrow();
  });

  it("keeps each day's XP, quests, freezes and areas, and the month's badges", () => {
    const r = rollupMonth(record(), "2026-10", TODAY);
    expect(r.days["2026-10-03"]).toEqual({
      xp: 10 + 11 + 5 + 5 + 15 + 5,
      quests: 5,
      freezes: 1,
      questXp: 10 + 11 + 5 + 5 + 15,
      areas: { "": 1, Home: 2, Health: 2 },
    });
    expect(r.days["2026-10-17"]).toEqual({
      xp: 12 + 5,
      quests: 2,
      questXp: 12 + 5,
      freezes: 0,
      areas: { "": 1, Health: 1 },
    });
    expect(r.badges).toEqual([{ name: "Kindling", day: "2026-10-17", at: at("2026-10-17", 18) }]);
  });

  it("names one-off wins biggest first, and counts routines (repeating, or a deleted quest done twice)", () => {
    const r = rollupMonth(record(), "2026-10", TODAY);
    expect(r.wins.map((w) => w.name)).toEqual(["Gone now", "One-off 2", "One-off 1", "One-off 0"]);
    expect(r.routines).toEqual({ Walk: 3 });
    expect(rollupMonth(record(), "2027-01", TODAY).wins.map((w) => w.name)).toEqual(["One-off 6", "Gone now"]);
  });

  it(`keeps at most ${String(WINS_PER_MONTH)} wins`, () => {
    const S = emptyState({
      log: Array.from({ length: 30 }, (_, i) => ({
        t: "quest" as const,
        at: at("2026-10-01") + i,
        day: "2026-10-01",
        id: 500 + i,
        name: `W${String(i)}`,
        g: "",
        xp: i,
      })),
    });
    const r = rollupMonth(S, "2026-10", TODAY);
    expect(r.wins).toHaveLength(WINS_PER_MONTH);
    expect(r.wins[0]?.name).toBe("W29");
  });
});

describe("rollableMonths", () => {
  it("offers whole months older than the 12 kept in detail, oldest first, and none already rolled", () => {
    const S = emptyState({
      log: ["2025-12-31", "2026-01-15", "2026-02-01", "2026-03-01"].map((day, i) => ({
        t: "badge" as const,
        at: i,
        day,
        name: "x",
      })),
    });
    expect(rollableMonths(S, "2027-02-10")).toEqual(["2025-12", "2026-01"]);
    S.rollups = { "2025-12": rollupMonth(S, "2025-12", "2027-02-10") };
    expect(rollableMonths(S, "2027-02-10")).toEqual(["2026-01"]);
  });
});

describe("reading rollups gives the same numbers as the log did", () => {
  const months = ["2026-10", "2026-11", "2026-12"];

  it("Journey's stats", () => {
    const S = record();
    expect(computeStats(rolled(S, months), TODAY)).toEqual(computeStats(S, TODAY));
  });

  it.each<[SummaryPeriod, number]>([
    ["day", 0],
    ["week", 0],
    ["month", 4],
    ["month", 5],
    ["year", 0],
    ["year", 1],
    ["all", 0],
  ])("the %s summary, %i back", (period, back) => {
    const S = record();
    expect(summaryFor(rolled(S, months), { period, today: TODAY, back })).toEqual(
      summaryFor(S, { period, today: TODAY, back }),
    );
  });

  it("never counts a month twice while its entries are still in the log", () => {
    const S = record();
    const both = structuredClone(S);
    both.rollups = { "2026-10": rollupMonth(S, "2026-10", TODAY) };
    expect(computeStats(both, TODAY)).toEqual(computeStats(S, TODAY));
    expect([...dayTotals(both).keys()].filter((d) => d.startsWith("2026-10"))).toEqual(["2026-10-03", "2026-10-17"]);
  });
});

describe("cleanRollups", () => {
  it("keeps well-formed months and drops anything else, so a bad copy can't break Journey", () => {
    const good = rollupMonth(record(), "2026-10", TODAY);
    const cleaned = cleanRollups({
      "2026-10": good,
      "2026-11": {
        days: { "2026-11-02": { xp: "7", quests: -1, freezes: 1, areas: { Home: 2, Bad: "x" } }, nope: {} },
      },
      "not-a-month": good,
      "2026-12": "junk",
    });
    expect(Object.keys(cleaned)).toEqual(["2026-10", "2026-11"]);
    expect(cleaned["2026-10"]).toEqual(good);
    expect(cleaned["2026-11"]).toEqual({
      days: { "2026-11-02": { xp: 7, questXp: 0, quests: 0, freezes: 1, areas: { Home: 2 } } },
      badges: [],
      wins: [],
      routines: {},
    });
    expect(cleanRollups("junk")).toEqual({});
  });

  it("runs when a saved state is upgraded", () => {
    const S = upgradeState({ quests: [], rollups: { "2026-10": "junk" } });
    expect(S.rollups).toEqual({});
  });
});

describe("the recap, win lists and memories read rollups too (4b)", () => {
  const months = ["2026-10", "2026-11", "2026-12"];

  it("wins and routines for a period are the same once its months are rolled up", () => {
    const S = record();
    const before = winsIn(S, "2026-01-01", "2026-12-31");
    const after = winsIn(rolled(S, months), "2026-01-01", "2026-12-31");
    expect(after).toEqual(before);
    expect(before.count).toBe(S.log.filter((e) => e.t === "quest" && e.day < "2027").length);
  });

  it("the recap of a rolled-up year is the same", () => {
    const S = record();
    expect(hasYear(rolled(S, months), 2026)).toBe(true);
    expect(buildRecap(rolled(S, months), 2026, "2027-01-10")).toEqual(buildRecap(S, 2026, "2027-01-10"));
  });

  it("memories of rolled-up days keep their ids and headlines", () => {
    const S = record();
    const key = (S2: State) =>
      candidates(S2, TODAY)
        .filter((m) => m.kind !== "mood")
        .map((m) => `${m.id} ${m.headline}`)
        .sort();
    expect(key(rolled(S, months))).toEqual(key(S));
  });

  it("check-in memories come from the check-ins, so rolling up the log keeps them", () => {
    const S = record();
    S.moods[0] = { ...S.moods[0], v: 8, note: "Good walk" };
    const mood = (S2: State) =>
      candidates(S2, TODAY)
        .filter((m) => m.kind === "mood")
        .map((m) => m.id);
    expect(mood(rolled(S, months))).toEqual(mood(S));
    expect(mood(S)).toHaveLength(1);
  });
});

describe("check-in XP stays sealed (PR 6)", () => {
  it("a rollup's day holds no check-in XP, and no day that only had a check-in", () => {
    const S = record();
    S.log.push({ t: "mood", at: at("2026-10-20"), day: "2026-10-20", v: 6, s: 10, note: "", xp: 5 });
    const r = rollupMonth(S, "2026-10", TODAY);
    expect(Object.keys(r.days)).toEqual(["2026-10-03", "2026-10-17"]);
    expect(JSON.stringify(r)).not.toContain("2026-10-20");
    expect(checkinXpOf(S.log, "2026-10")).toEqual({ "2026-10-03": 10, "2026-10-17": 5, "2026-10-20": 5 });
  });

  it("is added back on the device, so the numbers stay the same", () => {
    const S = record();
    const R = rolled(S, ["2026-10"]);
    expect(dayTotals(R).get("2026-10-03")?.xp).toBe(dayTotals(S).get("2026-10-03")?.xp);
  });
});

describe("compactMonth (PR 6)", () => {
  const archived = (S: State, months: string[]) => ({ ...structuredClone(S), archived: months });

  it("only trims a month that's archived and older than the 12 kept in detail", () => {
    expect(() => compactMonth(record(), "2026-10", TODAY)).toThrow(/archived/);
    expect(() => compactMonth(archived(record(), ["2027-02"]), "2027-02", TODAY)).toThrow(/detail/);
  });

  it("takes the month's entries out of the log, keeping its rollup and sealed check-in XP", () => {
    const S = archived(record(), ["2025-12"]);
    S.log.push({ t: "quest", at: at("2025-12-24"), day: "2025-12-24", id: 7, name: "Old", g: "", xp: 10 });
    S.log.push({ t: "mood", at: at("2025-12-24", 8), day: "2025-12-24", v: 6, s: 10, note: "", xp: 5 });
    const before = computeStats(S, TODAY);
    const C = compactMonth(S, "2025-12", TODAY);
    expect(C.log.some((e) => e.day.startsWith("2025-12"))).toBe(false);
    expect(C.rollups?.["2025-12"]?.days["2025-12-24"]).toMatchObject({ xp: 10, quests: 1 });
    expect(C.checkinXp).toEqual({ "2025-12-24": 5 });
    expect(computeStats(C, TODAY)).toEqual(before);
    expect(compactMonth(C, "2025-12", TODAY)).toEqual(C); // nothing left to trim: the same
  });
});

describe("dose XP in the day totals (medicine part 4)", () => {
  it("counts each day's dose XP, on the device only, without touching quests", async () => {
    const { saveMedicine, logDose, MED_XP } = await import("../../src/core/medicine");
    const m0 = saveMedicine(
      undefined,
      { name: "P", dose: "", kind: "scheduled", times: ["08:00"], repeat: "daily", note: "" },
      "2026-12-01",
    );
    const meds = logDose(m0, { medId: 1, slot: "08:00", status: "taken", at: 1, day: "2026-12-20" }).meds;
    const t = dayTotals({ log: [], meds }).get("2026-12-20");
    expect(t?.xp).toBe(MED_XP);
    expect(t?.quests).toBe(0);
    expect(dayTotals({ log: [] }).get("2026-12-20")).toBeUndefined();
  });
});
