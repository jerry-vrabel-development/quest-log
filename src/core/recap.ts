/**
 * The year-end recap (#36): what Journey offers to open from December 26 to January 31.
 *
 * It celebrates, so it holds only what was done and found. Mood is left out on purpose: someone
 * opening a treat shouldn't be met with their lowest number. The Year summary still has it.
 */
import { localYmd } from "./dates";
import { dayTotals, questDays, winsIn } from "./rollup";
import { summaryFor } from "./summary";
import { RARITIES, type LootItem, type Moment, type State } from "./types";

const AREAS_SHOWN = 5;
const WINS_SHOWN = 5;
const NAMES_SHOWN = 3;

export interface Recap {
  year: number;
  /** When the record began, if that's partway through the year. */
  since: string | null;
  quests: number;
  xp: number;
  /** Days with at least one thing done. */
  activeDays: number;
  areas: [area: string, quests: number][];
  busiest: { day: string; quests: number; names: string[] } | null;
  wins: string[];
  badges: string[];
  bestLoot: LootItem | null;
  comebacks: number;
  keepsake: { moment: Moment } | { note: string; day: string } | null;
}

/** The year to offer a recap of today, or null outside the season or with nothing to look back on. */
export function recapYear(S: State, today: string): number | null {
  const md = today.slice(5);
  const thisYear = Number(today.slice(0, 4));
  const year =
    md >= "12-26" ? thisYear
    : md <= "01-31" ? thisYear - 1
    : null;
  return year !== null && hasYear(S, year) ? year : null;
}

/** Whether any quest was done in a year. */
export const hasYear = (S: State, year: number): boolean =>
  [...dayTotals(S)].some(([day, t]) => t.quests > 0 && day.startsWith(`${String(year)}-`));

export function buildRecap(S: State, year: number, today: string, tz?: string): Recap {
  const back = Number(today.slice(0, 4)) - year;
  const { range, since, summary } = summaryFor(S, { period: "year", today, back, tz });
  const within = (day: string) => day >= range.start && day <= range.end;
  // Rolled-up months (design note 0002) and the log alike.
  const { wins } = winsIn(S, range.start, range.end);

  const byArea = new Map<string, string>();
  for (const e of wins) if (!byArea.has(e.g)) byArea.set(e.g, e.name);

  const { busiest } = summary;
  // Newest first, like the log, so quests with the same XP keep the order they had there.
  const names = (busiest ? (questDays(S).get(busiest.day)?.items ?? []) : [])
    .slice()
    .reverse()
    .sort((a, b) => b.xp - a.xp)
    .slice(0, NAMES_SHOWN)
    .map((e) => e.name);

  const bestLoot = S.inv
    .filter((i) => within(localYmd(i.at, tz)))
    .reduce<LootItem | null>((best, i) => (best && rank(best) >= rank(i) ? best : i), null);

  return {
    year,
    since,
    quests: summary.quests,
    xp: summary.xp,
    activeDays: [...dayTotals(S)].filter(([day, t]) => t.xp && within(day)).length,
    areas: summary.areas.slice(0, AREAS_SHOWN),
    busiest: busiest && { ...busiest, names },
    wins: [...byArea.values()].slice(0, WINS_SHOWN),
    badges: summary.badges,
    bestLoot,
    comebacks: summary.comebacks,
    keepsake: keepsakeOf(S, within),
  };
}

/** Rarity first, then the newest. */
const rank = (i: LootItem) => RARITIES.indexOf(i.rar) * 1e15 + i.at;

function keepsakeOf(S: State, within: (day: string) => boolean): Recap["keepsake"] {
  const newest = <T extends { at: number }>(xs: T[]) => [...xs].sort((a, b) => b.at - a.at).at(0);
  const moments = (S.moments ?? []).filter((m) => within(m.day));
  const moment = newest(moments.filter((m) => m.kind === "photo")) ?? newest(moments);
  if (moment) return { moment };
  const note = newest((S.notes ?? []).filter((n) => within(n.day)));
  return note ? { note: note.text, day: note.day } : null;
}
