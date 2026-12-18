/**
 * Summaries: what happened in a day, week, month or year, or in all, from the record (#36).
 *
 * Counts only go up (design principle 6). A summary says what happened and never compares one
 * period with another, so a slow week reads as what it was, not as a drop. For the same reason it
 * counts the days a mood rose and doesn't count the days it fell.
 */
import { addDays, formatYmd, localYmd, parseYmd } from "./dates";
import { KEEP_INV, KEEP_LOG } from "./rules";
import { moodDays } from "./stats";
import { badgeEvents, dayTotals } from "./rollup";
import { runs } from "./streaks";
import type { State } from "./types";

export const SUMMARY_PERIODS = ["day", "week", "month", "year", "all"] as const;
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

/** A period with a calendar of its own. All time has none: it starts where the record does. */
type CalendarPeriod = Exclude<SummaryPeriod, "all">;

/** The calendar day, week (Monday to Sunday), month or year holding `today`, or the one `back` before it. */
export function summaryRange(period: CalendarPeriod, today: string, back = 0): DateRange {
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
  if (period === "year") {
    const year = String(d.getUTCFullYear() - back);
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  const month = (offset: number, day: number) =>
    formatYmd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, day)));
  return { start: month(-back, 1), end: month(1 - back, 0) };
}

/** What happened in a range. `tz` is the user's time zone; leave it out on their own device. */
export function summarize(S: State, { start, end }: DateRange, tz?: string): Summary {
  const within = (day: string) => day >= start && day <= end;
  // Rolled-up months and the log together (design note 0002): the same numbers either way.
  const totals = [...dayTotals(S)].filter(([day]) => within(day));
  const badges = badgeEvents(S).filter((b) => within(b.day));

  const byArea = new Map<string, number>();
  const byDay = new Map<string, number>();
  for (const [day, t] of totals) {
    for (const [area, n] of Object.entries(t.areas))
      byArea.set(area || "Other", (byArea.get(area || "Other") ?? 0) + n);
    if (t.quests) byDay.set(day, t.quests);
  }
  const busiest = [...byDay].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];

  const lootDays = S.inv.map((i) => localYmd(i.at, tz));
  const oldestLoot = lootDays.reduce((a, b) => (b < a ? b : a), "9999-12-31");
  const lootKnown = S.inv.length < KEEP_INV || oldestLoot < start;

  const moods = S.moods.filter((m) => within(m.day));
  const values = moods.map((m) => m.v);
  const notes = (S.notes ?? []).filter((n) => within(n.day)).sort((a, b) => a.at - b.at);

  const out = {
    quests: totals.reduce((sum, [, t]) => sum + t.quests, 0),
    xp: totals.reduce((sum, [, t]) => sum + t.xp, 0),
    loot: lootKnown ? lootDays.filter(within).length : null,
    badges: badges.map((b) => b.name),
    areas: [...byArea].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    busiest: byDay.size > 1 ? { day: busiest[0], quests: busiest[1] } : null,
    // Every run of active days after the first one began with coming back. `days` keeps only the
    // latest 120, so days the log saw XP earned on fill in the rest of a year.
    comebacks: runs([...S.days, ...[...dayTotals(S)].filter(([, t]) => t.xp).map(([day]) => day)])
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
  return { ...out, empty: !totals.length && !badges.length && !out.loot && !out.mood && !out.notes.length };
}

/**
 * The first day of the record. The log keeps only its newest entries, so once it's full the record
 * starts where the log does: counting quests from any earlier day would leave some out.
 */
export function recordStart(S: State, today: string): string {
  const days = [...dayTotals(S).keys(), ...badgeEvents(S).map((b) => b.day)];
  if (S.log.length < KEEP_LOG) days.push(...S.moods.map((m) => m.day), ...(S.notes ?? []).map((n) => n.day));
  return days.reduce((a, b) => (b < a ? b : a), today);
}

export interface PeriodSummary {
  range: DateRange;
  /** When the record began, if that's partway through this year, or for all time. */
  since: string | null;
  summary: Summary;
}

/** Sums up one period: the one holding `today`, or the one `back` before it. */
export function summaryFor(
  S: State,
  { period, today, back = 0, tz }: { period: SummaryPeriod; today: string; back?: number; tz?: string },
): PeriodSummary {
  const first = recordStart(S, today);
  if (period === "all") {
    const range = { start: first, end: today };
    // The total is the truth: the log doesn't show every point (old entries, deleted check-ins).
    return { range, since: first, summary: { ...summarize(S, range, tz), xp: S.xp } };
  }
  const range = summaryRange(period, today, back);
  const partway = period === "year" && first > range.start && first <= range.end;
  return { range, since: partway ? first : null, summary: summarize(S, range, tz) };
}

/** Whether anything in the record happened before this day. */
export const hasEarlier = (S: State, day: string): boolean =>
  [...dayTotals(S).keys()].some((d) => d < day) ||
  S.moods.some((m) => m.day < day) ||
  (S.notes ?? []).some((n) => n.day < day);
