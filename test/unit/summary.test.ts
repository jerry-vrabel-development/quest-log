import { describe, expect, it } from "vitest";
import { KEEP_LOG } from "../../src/core/rules";
import { hasEarlier, recordStart, summarize, summaryFor, summaryRange } from "../../src/core/summary";
import type { LogEvent, LootItem, Mood } from "../../src/core/types";
import { emptyState } from "../helpers/fixtures";

const TZ = "America/Chicago";
const done = (day: string, name = "Walk", xp = 10, g = "Health"): LogEvent => ({
  t: "quest",
  at: 0,
  day,
  id: 1,
  name,
  g,
  xp,
});
const mood = (day: string, v: number, at = 0): Mood => ({ at, day, v, s: 10 });
const loot = (at: string): LootItem => ({ rar: "common", n: "Pebble", d: "", at: Date.parse(at) });

describe("summaryRange", () => {
  it("a day is that day", () => {
    expect(summaryRange("day", "2026-12-16")).toEqual({ start: "2026-12-16", end: "2026-12-16" });
    expect(summaryRange("day", "2026-03-01", 1)).toEqual({ start: "2026-02-28", end: "2026-02-28" });
  });

  it("a week runs Monday to Sunday, whichever day it is", () => {
    const week = { start: "2026-12-14", end: "2026-12-20" };
    for (const d of ["2026-12-14", "2026-12-16", "2026-12-20"]) expect(summaryRange("week", d)).toEqual(week);
    expect(summaryRange("week", "2026-12-21").start).toBe("2026-12-21");
    expect(summaryRange("week", "2026-12-16", 1)).toEqual({ start: "2026-12-07", end: "2026-12-13" });
  });

  it("a week can cross the new year, and the clock changes", () => {
    expect(summaryRange("week", "2027-01-01")).toEqual({ start: "2026-12-28", end: "2027-01-03" });
    expect(summaryRange("week", "2026-03-08")).toEqual({ start: "2026-03-02", end: "2026-03-08" });
    expect(summaryRange("week", "2026-11-01")).toEqual({ start: "2026-10-26", end: "2026-11-01" });
  });

  it("a month is the whole month, leap years and year ends included", () => {
    expect(summaryRange("month", "2026-12-16")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(summaryRange("month", "2028-02-10")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(summaryRange("month", "2026-03-31", 1)).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(summaryRange("month", "2027-01-15", 2)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
  });
});

describe("summarize", () => {
  const week = { start: "2026-12-14", end: "2026-12-20" };

  it("counts quests, XP and areas, first and last day included, and nothing outside", () => {
    const S = emptyState({
      log: [
        done("2026-12-21", "after", 100),
        done("2026-12-20", "last day", 5, "Work"),
        { t: "freeze", at: 0, day: "2026-12-16", xp: 5 },
        done("2026-12-14"),
        done("2026-12-14", "Stretch", 20),
        done("2026-12-13", "before", 100),
      ],
    });
    const s = summarize(S, week, TZ);
    expect(s).toMatchObject({
      quests: 3,
      xp: 40,
      areas: [
        ["Health", 2],
        ["Work", 1],
      ],
    });
    expect(s.busiest).toEqual({ day: "2026-12-14", quests: 2 });
  });

  it("a quest without an area counts under Other", () => {
    expect(summarize(emptyState({ log: [done("2026-12-14", "x", 5, "")] }), week, TZ).areas).toEqual([["Other", 1]]);
  });

  it("names a busiest day only when there was more than one to choose from", () => {
    expect(summarize(emptyState({ log: [done("2026-12-14"), done("2026-12-14")] }), week, TZ).busiest).toBeNull();
  });

  it("counts loot by the day it was found in the user's time zone", () => {
    const S = emptyState({
      inv: [
        loot("2026-12-21T06:00:00Z"), // midnight Monday in Chicago: next week
        loot("2026-12-21T05:59:00Z"), // 11:59 p.m. Sunday
        loot("2026-12-14T06:00:00Z"), // midnight Monday
        loot("2026-12-14T05:59:00Z"), // 11:59 p.m. the Sunday before
      ],
    });
    expect(summarize(S, week, TZ).loot).toBe(2);
  });

  it("leaves loot out when the bag no longer goes back far enough to count it", () => {
    const full = Array.from({ length: 300 }, () => loot("2026-12-16T12:00:00Z"));
    expect(summarize(emptyState({ inv: full }), week, TZ).loot).toBeNull();
    const older = [...full.slice(1), loot("2026-12-01T12:00:00Z")];
    expect(summarize(emptyState({ inv: older }), week, TZ).loot).toBe(299);
  });

  it("lists badges, and your own notes oldest first", () => {
    const S = emptyState({
      log: [
        { t: "badge", at: 0, day: "2026-12-15", name: "Kindling" },
        { t: "badge", at: 0, day: "2026-12-01", name: "Thaw" },
      ],
      notes: [
        { at: 2, day: "2026-12-16", text: "second" },
        { at: 1, day: "2026-12-15", text: "first" },
        { at: 0, day: "2026-12-01", text: "older" },
      ],
    });
    const s = summarize(S, week, TZ);
    expect(s.badges).toEqual(["Kindling"]);
    expect(s.notes).toEqual(["first", "second"]);
  });

  it("gives the mood range, the average of every check-in, and the days that rose", () => {
    const S = emptyState({
      moods: [
        mood("2026-12-14", 3, 1),
        mood("2026-12-14", 6, 2), // rose
        mood("2026-12-15", 8, 3),
        mood("2026-12-15", 5, 4), // fell: part of the range, not called out
        mood("2026-12-13", 1, 0),
      ],
    });
    expect(summarize(S, week, TZ).mood).toEqual({ low: 3, high: 8, average: 5.5, checks: 4, rose: 1 });
    expect(summarize(emptyState(), week, TZ).mood).toBeNull();
  });

  it("counts a comeback in the period it happened, even when the break began earlier", () => {
    const S = emptyState({ days: ["2026-12-10", "2026-12-15", "2026-12-16", "2026-12-18"] });
    expect(summarize(S, week, TZ).comebacks).toBe(2);
    expect(summarize(S, { start: "2026-12-07", end: "2026-12-13" }, TZ).comebacks).toBe(0); // the very first day
  });

  it("an empty period is empty, not an error", () => {
    const s = summarize(emptyState(), week, TZ);
    expect(s).toEqual({
      quests: 0,
      xp: 0,
      loot: 0,
      badges: [],
      areas: [],
      busiest: null,
      comebacks: 0,
      mood: null,
      notes: [],
      empty: true,
    });
  });

  it("a period with only a mood or a note isn't empty", () => {
    expect(summarize(emptyState({ moods: [mood("2026-12-14", 2)] }), week, TZ).empty).toBe(false);
    expect(summarize(emptyState({ notes: [{ at: 0, day: "2026-12-14", text: "x" }] }), week, TZ).empty).toBe(false);
  });
});

describe("a year, and all time", () => {
  const today = "2026-12-17";

  it("a year runs January to December, leap years included", () => {
    expect(summaryRange("year", today)).toEqual({ start: "2026-01-01", end: "2026-12-31" });
    expect(summaryRange("year", "2028-02-29", 1)).toEqual({ start: "2027-01-01", end: "2027-12-31" });
  });

  it("says since when, in a year the record began partway through", () => {
    const S = emptyState({ log: [done("2027-01-05"), done("2026-10-19")] });
    expect(summaryFor(S, { period: "year", today: "2027-01-09", back: 1 })).toMatchObject({
      range: { start: "2026-01-01", end: "2026-12-31" },
      since: "2026-10-19",
      summary: { quests: 1 },
    });
    expect(summaryFor(S, { period: "year", today: "2027-01-09" }).since).toBeNull(); // the whole year so far is there
  });

  it("never says since for shorter periods, or for a year before the record", () => {
    const S = emptyState({ log: [done("2026-12-16")] });
    for (const period of ["day", "week", "month"] as const) expect(summaryFor(S, { period, today }).since).toBeNull();
    expect(summaryFor(S, { period: "year", today, back: 1 })).toMatchObject({ since: null, summary: { empty: true } });
  });

  it("all time runs from the first thing in the record to today, and crosses years", () => {
    const S = emptyState({ log: [done("2027-01-05"), done("2026-10-19")], moods: [mood("2026-10-18", 5)] });
    const all = summaryFor(S, { period: "all", today: "2027-01-09" });
    expect(all).toMatchObject({ range: { start: "2026-10-18", end: "2027-01-09" }, since: "2026-10-18" });
    expect(all.summary.quests).toBe(2);
  });

  it("all-time XP is the XP you have, even where the log no longer shows how it was earned", () => {
    const S = emptyState({ xp: 500, log: [done(today, "Walk", 10)] });
    expect(summaryFor(S, { period: "all", today }).summary.xp).toBe(500);
    expect(summaryFor(S, { period: "year", today }).summary.xp).toBe(10);
  });

  it("once the log is full, the record starts where the log does", () => {
    const log = Array.from({ length: KEEP_LOG }, () => done("2026-11-05"));
    const moods = [mood("2026-10-18", 5)];
    expect(recordStart(emptyState({ log, moods }), today)).toBe("2026-11-05");
    expect(recordStart(emptyState({ log: log.slice(1), moods }), today)).toBe("2026-10-18");
  });

  it("an empty record starts today", () => {
    expect(recordStart(emptyState(), today)).toBe(today);
    expect(summaryFor(emptyState(), { period: "all", today }).summary.empty).toBe(true);
  });

  it("counts comebacks from the log too, since the list of active days only goes back 120", () => {
    const S = emptyState({
      days: ["2026-12-16", "2026-12-17"],
      log: [done("2026-12-16"), done("2026-03-10"), done("2026-03-01")],
    });
    expect(summaryFor(S, { period: "year", today }).summary.comebacks).toBe(2);
  });
});

describe("hasEarlier", () => {
  it("is true only while there's something in the record before the period", () => {
    const S = emptyState({ log: [done("2026-12-16"), done("2026-12-09")], moods: [mood("2026-12-02", 5)] });
    expect(hasEarlier(S, "2026-12-07")).toBe(true);
    expect(hasEarlier(S, "2026-12-02")).toBe(false);
    expect(hasEarlier(emptyState(), "2026-12-07")).toBe(false);
  });
});
