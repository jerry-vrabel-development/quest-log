import { describe, expect, it } from "vitest";
import { buildRecap, recapYear } from "../../src/core/recap";
import type { LogEvent, LootItem, Moment, Rarity } from "../../src/core/types";
import { emptyState, quest } from "../helpers/fixtures";

const noon = (day: string) => Date.parse(`${day}T18:00:00Z`);
let id = 100;
const done = (day: string, name = "Walk", xp = 10, g = "Health"): LogEvent => ({
  t: "quest",
  at: noon(day),
  day,
  id: id++,
  name,
  g,
  xp,
});
const loot = (day: string, rar: Rarity, n: string): LootItem => ({ rar, n, d: "", at: noon(day) });
const moment = (day: string, kind: Moment["kind"], caption: string): Moment => ({
  id: caption,
  at: noon(day),
  day,
  kind,
  caption,
});

describe("recapYear", () => {
  const S = emptyState({ log: [done("2026-10-19")] });

  it("offers the year from December 26 to January 31", () => {
    expect(recapYear(S, "2026-12-25")).toBeNull();
    expect(recapYear(S, "2026-12-26")).toBe(2026);
    expect(recapYear(S, "2026-12-31")).toBe(2026);
    expect(recapYear(S, "2027-01-01")).toBe(2026);
    expect(recapYear(S, "2027-01-31")).toBe(2026);
    expect(recapYear(S, "2027-02-01")).toBeNull();
  });

  it("isn't offered for a year without a single quest", () => {
    expect(recapYear(emptyState(), "2026-12-28")).toBeNull();
    expect(recapYear(emptyState({ log: [done("2027-01-02")] }), "2027-01-05")).toBeNull();
    expect(recapYear(emptyState({ moods: [{ at: 1, day: "2026-12-01", v: 2, s: 10 }] }), "2026-12-28")).toBeNull();
  });
});

describe("buildRecap", () => {
  it("counts the year, and only that year, even when opened in January", () => {
    const S = emptyState({ log: [done("2027-01-02", "New year", 50), done("2026-12-31"), done("2026-10-19")] });
    const r = buildRecap(S, 2026, "2027-01-05");
    expect(r).toMatchObject({ year: 2026, since: "2026-10-19", quests: 2, xp: 20, activeDays: 2 });
    expect(r.wins).not.toContain("New year");
  });

  it("names one win from each area, biggest first, so one busy area doesn't fill the list", () => {
    const S = emptyState({
      quests: [quest(1, { name: "Walk Bash", repeat: "daily" })],
      log: [
        done("2026-11-03", "Ship it", 50, "Work"),
        done("2026-11-04", "Ship more", 50, "Work"),
        done("2026-11-05", "Finish a canvas", 30, "Art"),
        done("2026-11-06", "See the dentist", 25, "Health"),
        { t: "quest", at: 1, day: "2026-11-07", id: 1, name: "Walk Bash", g: "Pet", xp: 50 },
      ],
    });
    expect(buildRecap(S, 2026, "2026-12-28").wins).toEqual(["Ship it", "Finish a canvas", "See the dentist"]);
  });

  it("describes the biggest day with a few of its quests", () => {
    const S = emptyState({
      log: [done("2026-11-15", "c"), done("2026-11-15", "b", 30), done("2026-11-15", "a"), done("2026-11-16")],
    });
    expect(buildRecap(S, 2026, "2026-12-28").busiest).toEqual({ day: "2026-11-15", quests: 3, names: ["b", "c", "a"] });
  });

  it("picks the rarest loot of the year, the newest if tied", () => {
    const S = emptyState({
      log: [done("2026-11-01")],
      inv: [
        loot("2027-01-02", "legendary", "Next year's"),
        loot("2026-12-01", "epic", "Newer"),
        loot("2026-11-01", "epic", "Older"),
        loot("2026-12-02", "common", "Pebble"),
      ],
    });
    expect(buildRecap(S, 2026, "2027-01-05").bestLoot?.n).toBe("Newer");
  });

  it("ends on something of theirs: a photo first, then any other moment, then a note", () => {
    const log = [done("2026-11-01")];
    const notes = [{ at: 1, day: "2026-11-02", text: "You've come back before." }];
    const song = moment("2026-12-05", "song", "our song");
    const photo = moment("2026-11-05", "photo", "Bash at the lake");
    const keepsake = (S: object) => buildRecap(emptyState({ log, ...S }), 2026, "2026-12-28").keepsake;
    expect(keepsake({ notes, moments: [photo, song] })).toEqual({ moment: photo });
    expect(keepsake({ notes, moments: [song] })).toEqual({ moment: song });
    expect(keepsake({ notes })).toEqual({ note: "You've come back before.", day: "2026-11-02" });
    expect(keepsake({ moments: [moment("2025-11-05", "photo", "another year")] })).toBeNull();
  });

  it("never mentions mood", () => {
    const S = emptyState({
      log: [done("2026-11-01")],
      moods: [{ at: 1, day: "2026-11-01", v: 1, s: 10, note: "awful" }],
    });
    expect(JSON.stringify(buildRecap(S, 2026, "2026-12-28"))).not.toMatch(/mood|awful/);
  });
});
