/**
 * Monthly rollups (design note 0002): a finished month's log, kept as daily totals, its badges, its
 * biggest one-off wins and its routines. Journey and the summaries read rollups for old months and
 * the log for the rest, and give exactly the same numbers either way. Nothing here removes anything
 * from the log: that happens only once a month is rolled up and archived (a later step).
 */
import { splitWins } from "./report";
import type { State } from "./types";

/** Months kept in full detail; older ones can be rolled up. */
export const KEEP_MONTHS = 12;
/** One-off wins kept per rolled-up month, biggest first. */
export const WINS_PER_MONTH = 20;

export interface DayTotals {
  /** All XP that day: quests, check-ins and freezes. */
  xp: number;
  /** XP from quests alone. */
  questXp: number;
  quests: number;
  freezes: number;
  /** Quests per area, keyed by the quest's own area ("" for none; readers show that as "Other"). */
  areas: Record<string, number>;
}
export interface RolledWin {
  id: number;
  name: string;
  g: string;
  xp: number;
  day: string;
  at: number;
}
export interface MonthRollup {
  days: Record<string, DayTotals>;
  badges: { name: string; day: string; at: number }[];
  wins: RolledWin[];
  /** Routine name → times done that month. */
  routines: Record<string, number>;
}
export type Rollups = Record<string, MonthRollup>;

export const monthOf = (day: string): string => day.slice(0, 7);
const lastDay = (month: string): string =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const has = (rolled: Rollups | undefined, month: string): boolean => !!rolled && Object.hasOwn(rolled, month);
const blank = (): DayTotals => ({ xp: 0, questXp: 0, quests: 0, freezes: 0, areas: {} });

function add(totals: Map<string, DayTotals> | Record<string, DayTotals>, e: State["log"][number]): void {
  const get = (day: string) => {
    if (totals instanceof Map) {
      const t = totals.get(day) ?? blank();
      totals.set(day, t);
      return t;
    }
    return (totals[day] ??= blank());
  };
  const t = get(e.day);
  t.xp += e.xp ?? 0;
  if (e.t === "quest") {
    t.quests++;
    t.questXp += e.xp;
    t.areas[e.g] = (t.areas[e.g] ?? 0) + 1;
  }
  if (e.t === "freeze") t.freezes++;
}

/** Rolls up one finished month from the log. Throws for this month or a later one. */
export function rollupMonth(S: Pick<State, "log" | "quests">, month: string, today: string): MonthRollup {
  if (month >= monthOf(today)) throw new RangeError(`${month} isn't finished yet`);
  const entries = S.log.filter((e) => monthOf(e.day) === month);
  const days: Record<string, DayTotals> = {};
  for (const e of [...entries].sort((a, b) => a.at - b.at)) add(days, e); // oldest first, as people lived it
  const { wins, routines } = splitWins(S as State, `${month}-01`, lastDay(month));
  return {
    days,
    badges: entries
      .flatMap((e) => (e.t === "badge" ? [{ name: e.name, day: e.day, at: e.at }] : []))
      .sort((a, b) => b.at - a.at),
    wins: wins.slice(0, WINS_PER_MONTH).map(({ id, name, g, xp, day, at }) => ({ id, name, g, xp, day, at })),
    routines: Object.fromEntries(routines),
  };
}

/** The oldest month kept in full detail ("YYYY-MM"): this month and the 12 before it. */
export const detailStart = (today: string): string =>
  new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - KEEP_MONTHS, 1))
    .toISOString()
    .slice(0, 7);

/** Finished months older than the ones kept in detail, with entries in the log and no rollup yet. */
export function rollableMonths(S: Pick<State, "log" | "rollups">, today: string): string[] {
  const cutoff = detailStart(today);
  const months = new Set(S.log.map((e) => monthOf(e.day)).filter((mo) => mo < cutoff && !has(S.rollups, mo)));
  return [...months].sort();
}

/** Every day's totals: rolled-up months from their rollup, the rest from the log (never both). */
export function dayTotals(S: Pick<State, "log" | "rollups">): Map<string, DayTotals> {
  const rolled = S.rollups ?? {};
  const out = new Map<string, DayTotals>();
  for (const r of Object.values(rolled))
    for (const [day, t] of Object.entries(r.days)) out.set(day, { ...t, areas: { ...t.areas } });
  for (const e of [...S.log].reverse()) if (!has(rolled, monthOf(e.day))) add(out, e); // oldest first
  return out;
}

/** Every badge earned, newest first, from rollups and the log alike. */
export function badgeEvents(S: Pick<State, "log" | "rollups">): { name: string; day: string; at: number }[] {
  const rolled = S.rollups ?? {};
  return [
    ...Object.values(rolled).flatMap((r) => r.badges),
    ...S.log.flatMap((e) =>
      e.t === "badge" && !has(rolled, monthOf(e.day)) ? [{ name: e.name, day: e.day, at: e.at }] : [],
    ),
  ].sort((a, b) => b.at - a.at);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Keeps only well-formed rollups from untrusted input (the server, a backup), so a bad copy can't break Journey. */
export function cleanRollups(input: unknown): Rollups {
  if (!isObj(input)) return {};
  const out: Rollups = {};
  for (const [month, r] of Object.entries(input)) {
    if (!/^\d{4}-\d{2}$/.test(month) || !isObj(r) || !isObj(r.days)) continue;
    const days: Record<string, DayTotals> = {};
    for (const [day, t] of Object.entries(r.days)) {
      if (!isDay(day) || monthOf(day) !== month || !isObj(t)) continue;
      const areas: Record<string, number> = {};
      if (isObj(t.areas)) for (const [a, n] of Object.entries(t.areas)) if (count(n)) areas[a] = count(n);
      days[day] = {
        xp: count(t.xp),
        questXp: count(t.questXp),
        quests: count(t.quests),
        freezes: count(t.freezes),
        areas,
      };
    }
    const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : []);
    out[month] = {
      days,
      badges: list(r.badges)
        .filter((b) => isDay(b.day))
        .map((b) => ({ name: text(b.name), day: String(b.day), at: count(b.at) })),
      wins: list(r.wins)
        .filter((w) => isDay(w.day))
        .slice(0, WINS_PER_MONTH)
        .map((w) => ({
          id: count(w.id),
          name: text(w.name),
          g: text(w.g),
          xp: count(w.xp),
          day: String(w.day),
          at: count(w.at),
        })),
      routines: Object.fromEntries(
        Object.entries(isObj(r.routines) ? r.routines : {})
          .map(([n, k]): [string, number] => [n, count(k)])
          .filter(([, k]) => k > 0),
      ),
    };
  }
  return out;
}

type Done = Pick<RolledWin, "id" | "name" | "g" | "xp" | "day" | "at">;

/**
 * Wins and routines in a range, from rollups and the log alike. The rule is the one Share and
 * Insights use: a routine is a repeating quest, or a since-deleted one done more than once in the
 * range. Rolled-up months bring their top wins (by id, so the rule still applies across months)
 * and their routine counts when the whole month is inside the range.
 */
export function winsIn(
  S: Pick<State, "log" | "quests" | "rollups">,
  start: string,
  end: string,
): { count: number; wins: Done[]; routines: [string, number][] } {
  const within = (day: string) => day >= start && day <= end;
  const rolled = S.rollups ?? {};
  const done: Done[] = [];
  const byName = new Map<string, number>();
  for (const [month, r] of Object.entries(rolled)) {
    done.push(...r.wins.filter((w) => within(w.day)));
    if (within(`${month}-01`) && within(lastDay(month)))
      for (const [name, n] of Object.entries(r.routines)) byName.set(name, (byName.get(name) ?? 0) + n);
  }
  for (const e of S.log)
    if (e.t === "quest" && within(e.day) && !has(rolled, monthOf(e.day)))
      done.push({ id: e.id, name: e.name, g: e.g, xp: e.xp, day: e.day, at: e.at });

  const repeating = new Set(S.quests.filter((q) => q.repeat !== "none").map((q) => q.id));
  const known = new Set(S.quests.map((q) => q.id));
  const times = new Map<number, number>();
  for (const e of done) times.set(e.id, (times.get(e.id) ?? 0) + 1);
  const isRoutine = (e: Done) => repeating.has(e.id) || (!known.has(e.id) && (times.get(e.id) ?? 0) > 1);
  for (const e of done) if (isRoutine(e)) byName.set(e.name, (byName.get(e.name) ?? 0) + 1);

  let count = 0;
  for (const [day, t] of dayTotals(S)) if (within(day)) count += t.quests;
  return {
    count,
    wins: done.filter((e) => !isRoutine(e)).sort((a, b) => b.xp - a.xp || a.at - b.at),
    routines: [...byName].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  };
}

export interface QuestDay {
  quests: number;
  /** XP from quests alone. */
  xp: number;
  /** Quests per area (the quest's own area, "" for none). */
  areas: Record<string, number>;
  /** What was done, oldest first: every quest from the log; the top wins from a rollup. */
  items: Done[];
}

/** Days with quests done, oldest first, from rollups and the log alike. */
export function questDays(S: Pick<State, "log" | "rollups">): Map<string, QuestDay> {
  const rolled = S.rollups ?? {};
  const out = new Map<string, QuestDay>();
  const totals = [...dayTotals(S)].filter(([, t]) => t.quests > 0).sort(([a], [b]) => a.localeCompare(b));
  for (const [day, t] of totals) out.set(day, { quests: t.quests, xp: t.questXp, areas: t.areas, items: [] });
  for (const r of Object.values(rolled)) for (const w of r.wins) out.get(w.day)?.items.push(w);
  for (const e of [...S.log].reverse())
    if (e.t === "quest" && !has(rolled, monthOf(e.day)))
      out.get(e.day)?.items.push({ id: e.id, name: e.name, g: e.g, xp: e.xp, day: e.day, at: e.at });
  for (const d of out.values()) d.items.sort((a, b) => a.at - b.at);
  return out;
}
