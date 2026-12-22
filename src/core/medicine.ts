/**
 * The medicine log (design note 0003). Off by default. Everything here, even whether it's turned
 * on, is sealed with check-ins (src/core/privacy.ts), so the server never sees a medicine.
 *
 * It's a log, not advice: it never suggests a dose or says whether another one is safe. It only
 * keeps what you enter and shows what you logged.
 */

import { addDays } from "./dates";
import type { Mood } from "./types";
import type { PrivateReminder } from "./privateReminders";

export const MED_REPEATS = ["daily", "weekdays", "weekly"] as const;
export type MedRepeat = (typeof MED_REPEATS)[number];
export const MED_KINDS = ["scheduled", "asNeeded"] as const;
export type MedKind = (typeof MED_KINDS)[number];

/** Scheduled times a day, at most. */
export const MAX_TIMES = 4;
const MAX_NAME = 80;
const MAX_DOSE = 40;
const MAX_NOTE = 120;

export interface Medicine {
  id: number;
  /** As you'd say it: "Aspirin". */
  name: string;
  /** Free text, as on the label: "2 tablets". */
  dose?: string;
  /** "scheduled": prescribed, at set times. "asNeeded": when you need it, like aspirin for a headache. */
  kind: MedKind;
  /** Scheduled only: "HH:MM", sorted. */
  times?: string[];
  /** Scheduled only. */
  repeat?: MedRepeat;
  note?: string;
  /** Scheduled only: a lock-screen reminder at each time (src/core/privateReminders.ts). */
  remind?: boolean;
  /** Stopped medicines stay on the list, so their doses keep a name. */
  active: boolean;
  /** The day it was added. */
  since: string;
}

export interface Dose {
  at: number;
  day: string;
  medId: number;
  status: "taken" | "skipped";
  /** Which scheduled time, "HH:MM". */
  slot?: string;
  note?: string;
  /** XP this dose earned (MED_XP or none), so undoing it gives back exactly that. */
  xp?: number;
}

export interface MedLog {
  on: boolean;
  nextId: number;
  list: Medicine[];
  /** Newest first. */
  doses: Dose[];
  /** "<medId>@<HH:MM>" → the random id of its private reminder, kept so ids don't change. */
  reminderIds?: Record<string, string>;
}

/** What the medicine form gives. */
export interface MedInput {
  name: string;
  dose: string;
  kind: MedKind;
  times: string[];
  repeat: MedRepeat;
  note: string;
  /** Scheduled only: remind at each time. */
  remind?: boolean;
}

const isTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const isDay = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);

/**
 * XP for a prescribed dose taken (design note 0003, decision 1): once per scheduled time.
 * As-needed doses and skips earn nothing, and nothing is ever taken away for a missed dose.
 */
export const MED_XP = 5;

/** What's wrong with the form, in words, or null if it's fine. */
export function medCheck(input: MedInput): string | null {
  const name = input.name.trim();
  if (!name) return "Give it a name.";
  if (name.length > MAX_NAME) return `Keep the name to ${String(MAX_NAME)} characters.`;
  if (input.dose.trim().length > MAX_DOSE) return `Keep the dose to ${String(MAX_DOSE)} characters.`;
  if (input.note.trim().length > MAX_NOTE) return `Keep the note to ${String(MAX_NOTE)} characters.`;
  if (input.kind === "scheduled") {
    const times = input.times.filter((t) => t.trim());
    if (!times.length) return "Add at least one time for a scheduled medicine.";
    if (!times.every(isTime)) return "Times look like 08:00.";
    if (new Set(times).size > MAX_TIMES) return `Up to ${String(MAX_TIMES)} times a day.`;
  }
  return null;
}

export const emptyMeds = (): MedLog => ({ on: false, nextId: 1, list: [], doses: [] });

function tidy(input: MedInput, id: number, since: string): Medicine {
  const med: Medicine = { id, name: input.name.trim(), kind: input.kind, active: true, since };
  const dose = input.dose.trim();
  const note = input.note.trim();
  if (dose) med.dose = dose;
  if (input.kind === "scheduled") {
    med.times = [...new Set(input.times.filter((t) => t.trim()))].sort();
    med.repeat = input.repeat;
    if (input.remind) med.remind = true;
  }
  if (note) med.note = note;
  return med;
}

/**
 * Adds a medicine (no id) or replaces one (with its id), and turns the log on. Throws the
 * medCheck message if the form isn't right.
 */
export function saveMedicine(meds: MedLog | undefined, input: MedInput, today: string, id?: number): MedLog {
  const problem = medCheck(input);
  if (problem) throw new Error(problem);
  const m = meds ?? emptyMeds();
  const old = id === undefined ? undefined : m.list.find((x) => x.id === id);
  if (old) {
    const next = { ...tidy(input, old.id, old.since), active: old.active };
    return { ...m, on: true, list: m.list.map((x) => (x.id === old.id ? next : x)) };
  }
  return { ...m, on: true, nextId: m.nextId + 1, list: [...m.list, tidy(input, m.nextId, today)] };
}

export function setActive(meds: MedLog, id: number, active: boolean): MedLog {
  return { ...meds, list: meds.list.map((x) => (x.id === id ? { ...x, active } : x)) };
}

/** "8:00 AM" from "08:00". */
export function clock12(t: string): string {
  const [h = 0, m = 0] = t.split(":").map(Number);
  return `${String(h % 12 || 12)}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const REPEAT_WORDS: Record<MedRepeat, string> = { daily: "every day", weekdays: "weekdays", weekly: "every week" };

const list = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1] ?? ""}`;

/** "10 mg · 8:00 AM and 8:00 PM, every day", or "2 tablets · as needed". */
export function describeMedicine(med: Medicine): string {
  const when =
    med.kind === "asNeeded" ?
      "as needed"
    : `${list((med.times ?? []).map(clock12))}, ${REPEAT_WORDS[med.repeat ?? "daily"]}`;
  return med.dose ? `${med.dose} · ${when}` : when;
}

const str = (x: unknown, max: number): string | undefined =>
  typeof x === "string" && x.trim() ? x.trim().slice(0, max) : undefined;

function cleanMedicine(x: unknown): Medicine | null {
  const m = x as Partial<Medicine> | null;
  if (!m || typeof m !== "object" || typeof m.id !== "number") return null;
  const name = str(m.name, MAX_NAME);
  if (!name || !MED_KINDS.includes(m.kind as MedKind) || !isDay(m.since)) return null;
  const med: Medicine = { id: m.id, name, kind: m.kind as MedKind, active: m.active !== false, since: m.since };
  const dose = str(m.dose, MAX_DOSE);
  const note = str(m.note, MAX_NOTE);
  if (dose) med.dose = dose;
  if (med.kind === "scheduled") {
    const times = Array.isArray(m.times) ? m.times.filter((t): t is string => typeof t === "string" && isTime(t)) : [];
    if (!times.length) return null;
    med.times = [...new Set(times)].sort().slice(0, MAX_TIMES);
    med.repeat = MED_REPEATS.includes(m.repeat as MedRepeat) ? m.repeat : "daily";
  }
  if (note) med.note = note;
  return med;
}

function cleanDose(x: unknown): Dose | null {
  const d = x as Partial<Dose> | null;
  if (!d || typeof d !== "object" || typeof d.at !== "number" || typeof d.medId !== "number" || !isDay(d.day))
    return null;
  if (d.status !== "taken" && d.status !== "skipped") return null;
  const out: Dose = { at: d.at, day: d.day, medId: d.medId, status: d.status };
  if (typeof d.slot === "string" && isTime(d.slot)) out.slot = d.slot;
  const note = str(d.note, MAX_NOTE);
  if (note) out.note = note;
  if (d.xp === MED_XP && d.status === "taken" && out.slot) out.xp = MED_XP;
  return out;
}

/** A saved or synced log, checked: anything malformed is dropped rather than trusted. */
export function cleanMeds(x: unknown): MedLog | undefined {
  const m = x as Partial<MedLog> | null;
  if (!m || typeof m !== "object") return undefined;
  const list = Array.isArray(m.list) ? m.list.map(cleanMedicine).filter((v): v is Medicine => v !== null) : [];
  const doses = Array.isArray(m.doses) ? m.doses.map(cleanDose).filter((v): v is Dose => v !== null) : [];
  const nextId = Math.max(typeof m.nextId === "number" ? m.nextId : 1, ...list.map((v) => v.id + 1));
  const out: MedLog = { on: m.on === true, nextId, list, doses };
  if (m.reminderIds && typeof m.reminderIds === "object") {
    const ids = Object.entries(m.reminderIds).filter(
      (e): e is [string, string] => typeof e[1] === "string" && /^[\w-]{1,40}$/.test(e[1]),
    );
    if (ids.length) out.reminderIds = Object.fromEntries(ids);
  }
  return out;
}

const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** Whether a scheduled medicine is taken on this day. */
function onDay(med: Medicine, day: string): boolean {
  if (day < med.since) return false;
  if (med.repeat === "weekdays") return weekday(day) >= 1 && weekday(day) <= 5;
  if (med.repeat === "weekly") return weekday(day) === weekday(med.since);
  return true;
}

const doseFor = (meds: MedLog, medId: number, day: string, slot: string) =>
  meds.doses.find((d) => d.medId === medId && d.day === day && d.slot === slot);

export interface DueDose {
  med: Medicine;
  slot: string;
}

/** Scheduled times that have come today ("HH:MM" now) and have nothing logged, earliest first. */
export function dueNow(meds: MedLog | undefined, day: string, time: string): DueDose[] {
  if (!meds?.on) return [];
  const due: DueDose[] = [];
  for (const med of meds.list) {
    if (!med.active || med.kind !== "scheduled" || !onDay(med, day)) continue;
    for (const slot of med.times ?? []) if (slot <= time && !doseFor(meds, med.id, day, slot)) due.push({ med, slot });
  }
  return due.sort((a, b) => a.slot.localeCompare(b.slot) || a.med.name.localeCompare(b.med.name));
}

export interface DoseInput {
  medId: number;
  status: Dose["status"];
  at: number;
  day: string;
  /** The scheduled time this dose is for; leave out for as-needed. */
  slot?: string;
}

/**
 * Logs a dose and says how much XP it earned. A scheduled time holds one entry: logging it again
 * replaces it (a skip can become taken later), and earns XP only the first time it's taken.
 */
export function logDose(meds: MedLog, input: DoseInput): { meds: MedLog; xp: number } {
  const med = meds.list.find((m) => m.id === input.medId);
  if (!med) throw new Error("That medicine isn't on the list.");
  const scheduled = med.kind === "scheduled" && input.slot !== undefined && (med.times ?? []).includes(input.slot);
  const old = scheduled && input.slot ? doseFor(meds, med.id, input.day, input.slot) : undefined;
  const earned = old?.xp ?? 0;
  const xp = scheduled && input.status === "taken" && earned === 0 ? MED_XP : 0;
  const dose: Dose = { at: input.at, day: input.day, medId: med.id, status: input.status };
  if (scheduled && input.slot) dose.slot = input.slot;
  if (xp || (earned && input.status === "taken")) dose.xp = xp || earned;
  const rest = meds.doses.filter((d) => d !== old);
  // A taken dose that becomes "skipped" keeps no XP: give it back.
  const back = old && input.status === "skipped" ? -earned : 0;
  return { meds: { ...meds, doses: [dose, ...rest].sort((a, b) => b.at - a.at) }, xp: xp + back };
}

/** Removes a dose (by when it was logged and which medicine) and gives back the XP it earned. */
export function undoDose(meds: MedLog, at: number, medId: number): { meds: MedLog; xp: number } {
  const dose = meds.doses.find((d) => d.at === at && d.medId === medId);
  if (!dose) return { meds, xp: 0 };
  return { meds: { ...meds, doses: meds.doses.filter((d) => d !== dose) }, xp: -(dose.xp ?? 0) };
}

/** The most recent dose of this medicine marked taken, if any. */
export const lastTaken = (meds: MedLog | undefined, medId: number): Dose | undefined =>
  meds?.doses.filter((d) => d.medId === medId && d.status === "taken").sort((a, b) => b.at - a.at)[0];

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"} ago`;

/** "just now", "45 minutes ago", "3 hours ago", "2 days ago": a fact, with no judgment attached. */
/**
 * The private reminders for these medicines: one per scheduled time of each active medicine with
 * reminders on, while the log is on. Each gets a random id (kept in the sealed half, so it stays
 * the same) and only its time and schedule; the name and dose never leave the sealed half.
 */
export function withReminders(
  meds: MedLog | undefined,
  newId: () => string,
): { meds: MedLog | undefined; privateReminders: PrivateReminder[] } {
  if (!meds) return { meds, privateReminders: [] };
  const old = meds.reminderIds ?? {};
  const ids: Record<string, string> = {};
  const out: PrivateReminder[] = [];
  if (meds.on)
    for (const med of meds.list) {
      if (!med.active || med.kind !== "scheduled" || !med.remind) continue;
      for (const time of med.times ?? []) {
        const key = `${String(med.id)}@${time}`;
        const id = old[key] ?? newId();
        ids[key] = id;
        const repeat = med.repeat ?? "daily";
        out.push(repeat === "weekly" ? { id, time, repeat, weekday: weekday(med.since) } : { id, time, repeat });
      }
    }
  out.sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const next: MedLog = { ...meds };
  if (Object.keys(ids).length) next.reminderIds = ids;
  else delete next.reminderIds;
  return { meds: next, privateReminders: out };
}

export function ago(now: number, at: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, "hour");
  return plural(Math.floor(hours / 24), "day");
}

/** How far back Journey's medicine section looks. */
export const SUMMARY_DAYS = 30;

interface Slot {
  day: string;
  slot: string;
}

/** Every scheduled time from `from` to now, and what was logged for it. */
function tallyScheduled(meds: MedLog, med: Medicine, from: string, today: string, now: string) {
  let due = 0;
  let taken = 0;
  const skipped: Slot[] = [];
  const missing: Slot[] = [];
  for (let day = from > med.since ? from : med.since; day <= today; day = addDays(day, 1)) {
    if (!onDay(med, day)) continue;
    for (const slot of med.times ?? []) {
      if (day === today && slot > now) continue;
      due++;
      const status = doseFor(meds, med.id, day, slot)?.status;
      if (status === "taken") taken++;
      else if (status === "skipped") skipped.push({ day, slot });
      else missing.push({ day, slot });
    }
  }
  return { due, taken, skipped, missing };
}

const times = (n: number, word = "time") => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

export interface MedSummaryLine {
  med: Medicine;
  text: string;
}

/**
 * Each medicine over the last 30 days, in words: what was taken, skipped and (for a schedule)
 * not logged, counting only scheduled times that have come by `now` ("HH:MM") today. It states
 * counts and never grades. A stopped medicine has no stop date, so it shows only what was logged.
 */
export function medSummary(meds: MedLog | undefined, today: string, now: string): MedSummaryLine[] {
  if (!meds?.on) return [];
  const from = addDays(today, 1 - SUMMARY_DAYS);
  const inRange = (d: Dose) => d.day >= from && d.day <= today;
  const out: MedSummaryLine[] = [];
  for (const med of meds.list) {
    const doses = meds.doses.filter((d) => d.medId === med.id && inRange(d));
    const taken = doses.filter((d) => d.status === "taken");
    if (!med.active) {
      if (doses.length) out.push({ med, text: `Taken ${times(taken.length)} · stopped` });
      continue;
    }
    if (med.kind === "asNeeded") {
      const days = new Set(taken.map((d) => d.day)).size;
      out.push({
        med,
        text:
          taken.length ?
            `Taken ${times(taken.length)} on ${times(days, "day")}`
          : `Not taken in the last ${String(SUMMARY_DAYS)} days`,
      });
      continue;
    }
    const { due, taken: tookCount, skipped: skippedSlots, missing } = tallyScheduled(meds, med, from, today, now);
    const skipped = skippedSlots.length;
    if (!due) {
      out.push({ med, text: "Nothing scheduled yet" });
      continue;
    }
    const parts = [`Taken ${String(tookCount)} of ${times(due, "scheduled time")}`];
    if (skipped) parts.push(`${String(skipped)} skipped`);
    if (missing.length) parts.push(`${String(missing.length)} not logged`);
    out.push({ med, text: parts.join(" · ") });
  }
  return out;
}

/** XP earned by doses, by day: Journey's day totals add it on the device (the server never sees doses). */
export function medXpByDay(meds: MedLog | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of meds?.doses ?? []) if (d.xp) out.set(d.day, (out.get(d.day) ?? 0) + d.xp);
  return out;
}

// ── Report for a doctor (part 5) ─────────────────────────────────────────────

export const REPORT_DAYS = [30, 90] as const;
/** Past this, a list of times ends with "and N more" so the page stays readable. */
const REPORT_LIST_MAX = 20;

export interface ReportOptions {
  today: string;
  /** "HH:MM" now, so times later today don't count as not logged. */
  now: string;
  days: number;
  /** Add mood check-ins (numbers only, never notes). Off unless chosen. */
  mood: boolean;
  /** The name on the profile; may be empty. */
  name: string;
  /** Medicines to include; all that have something to show if left out. */
  medIds?: number[];
  /** A timestamp as "HH:MM" on this device. */
  clockOf: (at: number) => string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthDay = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${String(Number(day.slice(8, 10)))}`;
const year = (day: string) => day.slice(0, 4);

function capped(items: string[]): string {
  const shown = items.slice(0, REPORT_LIST_MAX);
  if (items.length > REPORT_LIST_MAX) shown.push(`and ${String(items.length - REPORT_LIST_MAX)} more`);
  return shown.join(" · ");
}

/**
 * Plain text the person can show a doctor: what was logged, in words, with no
 * grades and no XP. It stays on the device: printed, saved as a PDF or copied.
 */
export function medReport(meds: MedLog | undefined, moods: readonly Mood[], o: ReportOptions): string {
  const from = addDays(o.today, 1 - o.days);
  const span =
    year(from) === year(o.today) ?
      `${monthDay(from)} – ${monthDay(o.today)}, ${year(o.today)}`
    : `${monthDay(from)}, ${year(from)} – ${monthDay(o.today)}, ${year(o.today)}`;
  const out = [
    `Medicine log · ${span} (last ${String(o.days)} days)`,
    `Logged${o.name ? ` by ${o.name}` : ""} in Quest Log. Self-reported, not verified.`,
  ];
  const at = (s: Slot) => `${monthDay(s.day)}, ${clock12(s.slot)}`;
  const chosen = (meds?.list ?? []).filter((m) => !o.medIds || o.medIds.includes(m.id));
  let shown = 0;
  for (const med of chosen) {
    const doses = (meds?.doses ?? [])
      .filter((d) => d.medId === med.id && d.day >= from && d.day <= o.today)
      .sort((a, b) => a.at - b.at);
    const taken = doses.filter((d) => d.status === "taken");
    if (!med.active && !doses.length) continue;
    shown++;
    out.push("", `${med.name} · ${describeMedicine(med)}${med.active ? "" : " · stopped"}`);
    if (med.kind === "asNeeded" || !med.active) {
      const days = new Set(taken.map((d) => d.day)).size;
      out.push(taken.length ? `Taken ${times(taken.length)} on ${times(days, "day")}` : "Not taken");
      if (taken.length) out.push(capped(taken.map((d) => `${monthDay(d.day)}, ${clock12(o.clockOf(d.at))}`)));
      continue;
    }
    // A missing meds log can't reach here: `chosen` would be empty.
    const t = tallyScheduled(meds ?? emptyMeds(), med, from, o.today, o.now);
    if (!t.due) {
      out.push("Nothing scheduled yet");
      continue;
    }
    const parts = [`Taken ${String(t.taken)} of ${times(t.due, "scheduled time")}`];
    if (t.skipped.length) parts.push(`${String(t.skipped.length)} skipped`);
    if (t.missing.length) parts.push(`${String(t.missing.length)} not logged`);
    out.push(parts.join(" · "));
    if (t.skipped.length) out.push(`Skipped: ${capped(t.skipped.map(at))}`);
    if (t.missing.length) out.push(`Not logged: ${capped(t.missing.map(at))}`);
  }
  if (!shown) out.push("", "No medicines chosen.");
  if (o.mood) {
    const byDay = new Map<string, number[]>();
    for (const m of [...moods].sort((a, b) => a.at - b.at)) {
      if (m.day < from || m.day > o.today) continue;
      byDay.set(m.day, [...(byDay.get(m.day) ?? []), m.v]);
    }
    out.push("", "Mood check-ins (1–10)");
    out.push(
      byDay.size ? capped([...byDay].map(([day, vs]) => `${monthDay(day)}: ${vs.join(", ")}`)) : "None in this period",
    );
  }
  return out.join("\n");
}
