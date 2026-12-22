/**
 * Private reminders (design note 0003, part 3): a time and a schedule, and nothing else. They sit
 * in the readable half so the server's cron can wake the phone, but carry no name and nothing
 * linking them to what they're for. The notification always says the same words; the app shows
 * what it is once it's opened. Medicine is the first (and so far only) thing that makes them.
 */
import { localYmd, zonedTimeToUtc } from "./dates";
import type { DueReminder } from "./reminders";

export const PRIVATE_TITLE = "Quest Log reminder";
export const PRIVATE_BODY = "Open Quest Log to see it.";
/** If the cron or the app misses the moment, it can still go out this long after. */
export const PRIVATE_GRACE_MS = 2 * 3600_000;

export const PRIVATE_REPEATS = ["daily", "weekdays", "weekly"] as const;
export type PrivateRepeat = (typeof PRIVATE_REPEATS)[number];

export interface PrivateReminder {
  /** Random, and not any id from the sealed half. */
  id: string;
  /** "HH:MM", local time. */
  time: string;
  repeat: PrivateRepeat;
  /** Weekly only: 0 Sunday … 6 Saturday. */
  weekday?: number;
}

const isTime = (t: unknown): t is string => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

function onDay(r: PrivateReminder, day: string): boolean {
  const wd = weekdayOf(day);
  if (r.repeat === "weekdays") return wd >= 1 && wd <= 5;
  if (r.repeat === "weekly") return wd === r.weekday;
  return true;
}

/** Private reminders that should go out now, in the person's time zone. Each key fires once a day. */
export function duePrivateReminders(
  state: { privateReminders?: PrivateReminder[] },
  tz: string,
  now: number,
): DueReminder[] {
  const today = localYmd(now, tz);
  const out: DueReminder[] = [];
  for (const r of state.privateReminders ?? []) {
    if (!onDay(r, today)) continue;
    const at = zonedTimeToUtc(today, r.time, tz);
    if (now < at || now > at + PRIVATE_GRACE_MS) continue;
    out.push({ key: `p-${r.id}@${today}`, title: PRIVATE_TITLE, body: PRIVATE_BODY });
  }
  return out;
}

/** Saved or synced reminders, checked: anything malformed is dropped. */
export function cleanPrivateReminders(x: unknown): PrivateReminder[] {
  if (!Array.isArray(x)) return [];
  const out: PrivateReminder[] = [];
  for (const v of x) {
    const r = v as Partial<PrivateReminder> | null;
    if (!r || typeof r !== "object") continue;
    if (typeof r.id !== "string" || !/^[\w-]{1,40}$/.test(r.id) || !isTime(r.time)) continue;
    if (!PRIVATE_REPEATS.includes(r.repeat as PrivateRepeat)) continue;
    const repeat = r.repeat as PrivateRepeat;
    if (repeat === "weekly") {
      if (!Number.isInteger(r.weekday) || (r.weekday as number) < 0 || (r.weekday as number) > 6) continue;
      out.push({ id: r.id, time: r.time, repeat, weekday: r.weekday });
    } else out.push({ id: r.id, time: r.time, repeat });
  }
  return out;
}
