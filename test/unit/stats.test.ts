import { describe, expect, it } from "vitest";
import { completeQuest, recordFreeze, recordMood } from "../../src/core/rules";
import { BADGES, checkBadges, computeStats, moodByDay, moodDays } from "../../src/core/stats";
import { emptyState, quest } from "../helpers/fixtures";

const T = "2026-10-22";
const when = { today: T, now: 5_000 };

describe("moodByDay", () => {
  it("keeps the last check-in of each day", () => {
    const m = moodByDay([
      { at: 2, day: T, v: 6, s: 10 },
      { at: 1, day: T, v: 3, s: 10 },
      { at: 3, day: "2026-10-21", v: 5, s: 10 },
    ]);
    expect(m[T]?.v).toBe(6);
    expect(Object.keys(m)).toHaveLength(2);
  });
});

describe("moodDays", () => {
  /** A day of check-ins from values, one minute apart. */
  const day = (...vs: number[]) => moodDays(vs.map((v, i) => ({ at: i * 60_000, day: T, v, s: 10 })))[T];

  it("collects each day's check-ins in order, with the lowest, highest and latest", () => {
    const days = moodDays([
      { at: 30, day: T, v: 6, s: 10 },
      { at: 10, day: T, v: 3, s: 10 },
      { at: 20, day: T, v: 8, s: 10 },
      { at: 5, day: "2026-10-21", v: 5, s: 10 },
    ]);
    expect(Object.keys(days).sort()).toEqual(["2026-10-21", T]);
    expect(days[T]?.checks.map((m) => m.v)).toEqual([3, 8, 6]);
    expect(days[T]).toMatchObject({ low: 3, high: 8, last: { v: 6 } });
  });

  it("direction goes from the first check-in to the latest, whatever happened between", () => {
    expect(day(3, 6)?.direction).toBe("rose");
    expect(day(7, 2, 5)?.direction).toBe("fell");
    expect(day(4, 9, 4)).toMatchObject({ direction: "level", low: 4, high: 9 });
  });

  it("one check-in has no direction, and a day without any isn't there", () => {
    expect(day(5)).toMatchObject({ direction: "single", low: 5, high: 5 });
    expect(day()).toBeUndefined();
  });

  it("doesn't reorder the check-ins it was given", () => {
    const moods = [2, 1].map((at) => ({ at, day: T, v: 5, s: 10 }));
    moodDays(moods);
    expect(moods.map((m) => m.at)).toEqual([2, 1]);
  });
});

describe("computeStats", () => {
  it("counts quests by category and XP by day", () => {
    const S = emptyState({ quests: [quest(1, { g: "Career", xp: 20 }), quest(2, { g: "Bash", xp: 10 })] });
    S.quests.forEach((q) => completeQuest(S, q, when));
    recordFreeze(S, when);
    const st = computeStats(S, T);
    expect(st.quests).toBe(2);
    expect(st.byCat).toEqual({ Career: 1, Bash: 1 });
    expect(st.xpByDay[T]).toBe(35);
    expect(st.freezes).toBe(1);
  });

  it("counts a quest finished on a low-mood day as a low-day win", () => {
    const S = emptyState({ quests: [quest(1)] });
    recordMood(S, 3, "", when);
    completeQuest(S, S.quests[0], when);
    expect(computeStats(S, T).lowDayWins).toBe(1);
  });
});

describe("checkBadges", () => {
  it("awards new badges once, logs them, and keeps the earned time", () => {
    const S = emptyState({ quests: [quest(1)] });
    completeQuest(S, S.quests[0], when);
    const earned = checkBadges(S, when);
    expect(earned.map((b) => b.id)).toEqual(["first-step"]);
    expect(S.badges["first-step"]).toBe(5_000);
    expect(S.log[0]).toMatchObject({ t: "badge", name: "First Step" });
    expect(checkBadges(S, { today: T, now: 9_999 })).toEqual([]);
    expect(S.badges["first-step"]).toBe(5_000);
  });

  it("awards several at once when they're all earned", () => {
    const S = emptyState({ quests: [quest(1)] });
    recordMood(S, 2, "", when);
    recordFreeze(S, when);
    completeQuest(S, S.quests[0], when);
    expect(checkBadges(S, when).map((b) => b.id)).toEqual(["first-step", "thaw", "check-in", "low-day-hero"]);
  });

  it("every badge has a unique id", () => {
    expect(new Set(BADGES.map((b) => b[0])).size).toBe(BADGES.length);
  });
});
