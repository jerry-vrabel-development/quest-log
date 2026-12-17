/**
 * Summaries: what happened in a day, a week or a month, from the record (#36).
 *
 * Counts only go up (design principle 6). A summary says what happened and never compares one
 * period with another, so a slow week reads as what it was, not as a drop. For the same reason it
 * counts the days a mood rose and doesn't count the days it fell.
 */
import { addDays, formatYmd, localYmd, parseYmd } from "./dates";
import { KEEP_INV } from "./rules";
import { moodDays } from "./stats";
import { runs } from "./streaks";
import type { State } from "./types";

export const SUMMARY_PERIODS = ["day", "week", "month"] as const;
export type SummaryPeriod = (typeof SUMMARY_PERIODS)[number];

/** First and last day, both included. */
export interface DateRange {
  start: string;
  end: string;
}

export interface Summary {
  quests: number;
  xp: number;
  /** Null when the loot bag, which keeps only the newest items, no longer goes back this far. */
  loot: number | null;
  badges: string[];
  /** Quests by area, most first. */
  areas: [area: string, quests: number][];
  /** The day with the most quests (the earliest if tied), when quests were done on more than one. */
  busiest: { day: string; quests: number } | null;
  comebacks: number;
  mood: { low: number; high: number; average: number; checks: number; rose: number } | null;
  /** Notes from past you, oldest first. */
  notes: string[];
  empty: boolean;
}

/** The calendar day, week (Monday to Sunday) or month holding `today`, or the one `back` before it. */
export function summaryRange(period: SummaryPeriod, today: string, back = 0): DateRange {
  if (period === "day") {
    const day = addDays(today, -back);
    return { start: day, end: day };
  }
  const d = parseYmd(today);
  if (period === "week") {
    const sinceMonday = (d.getUTCDay() + 6) % 7;
    const start = addDays(today, -sinceMonday - 7 * back);
    return { start, end: addDays(start, 6) };
  }
  const month = (offset: number, day: number) =>
    formatYmd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, day)));
  return { start: month(-back, 1), end: month(1 - back, 0) };
}

/** What happened in a range. `tz` is the user's time zone; leave it out on their own device. */
export function summarize(S: State, { start, end }: DateRange, tz?: string): Summary {
  const within = (day: string) => day >= start && day <= end;
  const log = S.log.filter((e) => within(e.day));
  const quests = log.filter((e) => e.t === "quest");

  const byArea = new Map<string, number>();
  const byDay = new Map<string, number>();
  for (const e of quests) {
    const area = e.g || "Other";
    byArea.set(area, (byArea.get(area) ?? 0) + 1);
    byDay.set(e.day, (byDay.get(e.day) ?? 0) + 1);
  }
  const busiest = [...byDay].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];

  const lootDays = S.inv.map((i) => localYmd(i.at, tz));
  const oldestLoot = lootDays.reduce((a, b) => (b < a ? b : a), "9999-12-31");
  const lootKnown = S.inv.length < KEEP_INV || oldestLoot < start;

  const moods = S.moods.filter((m) => within(m.day));
  const values = moods.map((m) => m.v);
  const notes = (S.notes ?? []).filter((n) => within(n.day)).sort((a, b) => a.at - b.at);

  const out = {
    quests: quests.length,
    xp: log.reduce((sum, e) => sum + (e.xp ?? 0), 0),
    loot: lootKnown ? lootDays.filter(within).length : null,
    badges: log.filter((e) => e.t === "badge").map((e) => e.name),
    areas: [...byArea].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    busiest: byDay.size > 1 ? { day: busiest[0], quests: busiest[1] } : null,
    // Every run of active days after the first one began with coming back.
    comebacks: runs(S.days)
      .slice(1)
      .filter((r) => within(r.start)).length,
    mood:
      values.length ?
        {
          low: Math.min(...values),
          high: Math.max(...values),
          average: values.reduce((a, b) => a + b, 0) / values.length,
          checks: values.length,
          rose: Object.values(moodDays(moods)).filter((d) => d?.direction === "rose").length,
        }
      : null,
    notes: notes.map((n) => n.text),
  };
  return { ...out, empty: !log.length && !out.loot && !out.mood && !out.notes.length };
}

/** Whether anything in the record happened before this day. */
export const hasEarlier = (S: State, day: string): boolean =>
  S.log.some((e) => e.day < day) || S.moods.some((m) => m.day < day) || (S.notes ?? []).some((n) => n.day < day);
