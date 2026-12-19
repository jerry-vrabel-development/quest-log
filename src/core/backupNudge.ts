/**
 * The backup reminder. Without sync, everything (the yearly archive included) lives on one
 * device, and a lost or reset phone takes it all. So, about once a month, a gentle note offers to
 * save a backup file. With sync on, the encrypted cloud copy covers it and the note never shows.
 */
import { addDays, daysBetween } from "./dates";
import type { State } from "./types";

/** How long after the last backup (or after starting) the note shows. */
export const BACKUP_EVERY_DAYS = 30;
/** How long "Not now" keeps it away. */
export const SNOOZE_DAYS = 7;

export interface NudgeInput {
  today: string;
  syncOn: boolean;
  /** Day of the last backup saved on this device, or null if never. */
  lastBackup: string | null;
  /** First day the note may show again after "Not now". */
  snoozedUntil: string | null;
  /** The earliest day with anything logged, or null if nothing is. */
  firstDay: string | null;
}

export function backupDue({ today, syncOn, lastBackup, snoozedUntil, firstDay }: NudgeInput): boolean {
  if (syncOn || firstDay === null) return false;
  if (snoozedUntil !== null && today < snoozedUntil) return false;
  return daysBetween(lastBackup ?? firstDay, today) >= BACKUP_EVERY_DAYS;
}

export const snoozeUntil = (today: string): string => addDays(today, SNOOZE_DAYS);

/** The earliest day on record: the log, or a month already moved to the yearly archive. */
export function firstDay(S: State): string | null {
  const days = [...S.log.map((e) => e.day), ...(S.archived ?? []).map((m) => `${m}-01`)];
  return days.length ? days.reduce((a, b) => (b < a ? b : a)) : null;
}

export function backupLine(today: string, lastBackup: string | null): string {
  if (lastBackup === null) {
    return "Your quests are saved only on this device, with no backup yet. A backup file keeps them safe if anything happens to it.";
  }
  const n = daysBetween(lastBackup, today);
  return `Your quests are saved only on this device, and the last backup was ${String(n)} days ago. A new one keeps everything since then safe.`;
}
