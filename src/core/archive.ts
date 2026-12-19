/**
 * The yearly archive (design note 0002): the raw log entries of rolled-up months, one file per year,
 * kept on the device and, with sync, sealed with the vault key in the cloud like moment files. It's
 * the full-detail copy that lets old entries leave the log one day, and it's only ever added to.
 */
import { detailStart, monthOf } from "./rollup";
import type { LogEvent, State } from "./types";

export const ARCHIVE_VERSION = 1;

export interface ArchiveFile {
  v: typeof ARCHIVE_VERSION;
  year: number;
  /** "YYYY-MM" → that month's entries, as the log held them (newest first). */
  months: Record<string, LogEvent[]>;
}

/** Stored under this id on the device and in the cloud (fits the media id rule). */
export const archiveId = (year: number): string => `archive-${String(year)}`;
export const ARCHIVE_PREFIX = "archive-";

const MONTH_RE = /^\d{4}-\d{2}$/;

/** Puts a month's entries into the year's file (a new file if there's none). Replaces that month. */
export function addMonth(file: ArchiveFile | null, year: number, month: string, entries: LogEvent[]): ArchiveFile {
  if (!MONTH_RE.test(month) || Number(month.slice(0, 4)) !== year)
    throw new RangeError(`${month} isn't in ${String(year)}`);
  if (entries.some((e) => e.day.slice(0, 7) !== month)) throw new RangeError(`an entry isn't from ${month}`);
  return { v: ARCHIVE_VERSION, year, months: { ...(file?.months ?? {}), [month]: structuredClone(entries) } };
}

const entryKey = (e: LogEvent) => JSON.stringify(e);

/** Whether a file read back holds every one of these entries for the month. */
export function hasMonth(file: ArchiveFile | null, month: string, entries: LogEvent[]): boolean {
  const kept = file?.months[month];
  if (!kept) return false;
  const there = new Set(kept.map(entryKey));
  return entries.every((e) => there.has(entryKey(e)));
}

/** Joins two copies of a year (this device's and the cloud's): every month from both, the fuller copy of each. */
export function mergeArchives(a: ArchiveFile | null, b: ArchiveFile | null): ArchiveFile | null {
  if (!a || !b) return a ?? b;
  const months: Partial<Record<string, LogEvent[]>> = { ...a.months };
  for (const [m, entries] of Object.entries(b.months))
    if (entries.length > (months[m]?.length ?? -1)) months[m] = entries;
  return { v: ARCHIVE_VERSION, year: a.year, months: months as Record<string, LogEvent[]> };
}

const isEntry = (e: unknown): e is LogEvent =>
  typeof e === "object" &&
  e !== null &&
  typeof (e as LogEvent).t === "string" &&
  typeof (e as LogEvent).at === "number" &&
  typeof (e as LogEvent).day === "string";

/** Reads a file from the device or the cloud. Null if it isn't an archive for this year. */
export function parseArchive(text: string, year: number): ArchiveFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const f = raw as { v?: unknown; year?: unknown; months?: unknown };
  if (f.v !== ARCHIVE_VERSION || f.year !== year || typeof f.months !== "object" || f.months === null) return null;
  const months: Record<string, LogEvent[]> = {};
  for (const [m, entries] of Object.entries(f.months))
    if (MONTH_RE.test(m) && Number(m.slice(0, 4)) === year && Array.isArray(entries))
      months[m] = entries.filter(isEntry).filter((e) => e.day.slice(0, 7) === m);
  return { v: ARCHIVE_VERSION, year, months };
}

/** The months marked archived, from untrusted input: real months, once each, in order. */
export function cleanArchived(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((m): m is string => typeof m === "string" && MONTH_RE.test(m)))].sort();
}

/** Months older than the ones kept in detail, with entries in the log, not yet safely archived. Oldest first. */
export function archivableMonths(S: Pick<State, "log" | "archived">, today: string): string[] {
  const cutoff = detailStart(today);
  const done = new Set(S.archived ?? []);
  return [...new Set(S.log.map((e) => monthOf(e.day)).filter((m) => m < cutoff && !done.has(m)))].sort();
}

/** A month's entries as the log holds them now. */
export const monthEntries = (S: Pick<State, "log">, month: string): LogEvent[] =>
  S.log.filter((e) => monthOf(e.day) === month);

/** A backup file: the state, plus each year's archive, so old months travel with it (sync or not). */
export const withArchives = <T extends object>(S: T, archives: ArchiveFile[]): T & { archiveFiles?: ArchiveFile[] } =>
  archives.length ? { ...S, archiveFiles: archives } : S;

/** Takes a backup apart: the state to restore, and the valid archives it carried (none in older backups). */
export function splitBackup(data: unknown): { state: unknown; archives: ArchiveFile[] } {
  if (typeof data !== "object" || data === null) return { state: data, archives: [] };
  const { archiveFiles, ...state } = data as { archiveFiles?: unknown };
  const archives = (Array.isArray(archiveFiles) ? archiveFiles : []).flatMap((f) => {
    const year = typeof f === "object" && f !== null ? (f as { year?: unknown }).year : undefined;
    const parsed = typeof year === "number" ? parseArchive(JSON.stringify(f), year) : null;
    return parsed ? [parsed] : [];
  });
  return { state, archives };
}
