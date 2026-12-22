/**
 * Your whole history as a spreadsheet (CSV), so it never lives only in the app. Everything the app
 * still holds goes in: the log, plus check-ins that have already left it (moods are kept apart), and
 * medicine doses while the medicine log is on.
 */
import { describeExtras, type Extras } from "./checkin";
import { clock12, type Dose, type MedLog } from "./medicine";
import { KEEP_LOG } from "./rules";
import type { LogEvent, Mood, State } from "./types";

const HEADER = ["Date", "Time", "Type", "What", "Area", "XP", "Mood", "Tags", "Details", "Note", "Via"];

/** A cell that a spreadsheet would run as a formula is turned into plain text (OWASP CSV injection). */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const details = (e: Extras) => describeExtras({ ...e, tags: undefined });

function checkinRow(m: Mood | Extract<LogEvent, { t: "mood" }>, time: string, xp: string): string[] {
  return [
    m.day,
    time,
    "Check-in",
    `Mood ${String(m.v)} out of 10`,
    "",
    xp,
    String(m.v),
    (m.tags ?? []).join("; "),
    details(m),
    m.note ?? "",
    m.via ?? "",
  ];
}

function row(e: LogEvent, time: string): string[] {
  const xp = e.xp === undefined ? "" : String(e.xp);
  const blank = (type: string, what: string, area = "") => [e.day, time, type, what, area, xp, "", "", "", "", ""];
  switch (e.t) {
    case "quest":
      return [...blank("Quest", e.name, e.g).slice(0, 10), e.via ?? ""];
    case "mood":
      return checkinRow(e, time, xp);
    case "freeze":
      return blank("Freeze broken", e.step ?? "");
    case "badge":
      return blank("Badge", e.name);
  }
}

function doseRow(d: Dose, meds: MedLog, time: string): string[] {
  const med = meds.list.find((m) => m.id === d.medId);
  const what = med ? [med.name, med.dose].filter(Boolean).join(" · ") : "A medicine no longer on the list";
  const status = d.status === "taken" ? "Taken" : "Skipped";
  const when = d.slot ? `for ${clock12(d.slot)}` : "as needed";
  const xp = d.xp ? String(d.xp) : "";
  return [d.day, time, "Medicine", what, "", xp, "", "", `${status} · ${when}`, d.note ?? "", ""];
}

/**
 * The CSV text, oldest first, with a byte-order mark so spreadsheet apps read it as UTF-8.
 * `archived` adds entries from the yearly archive (months that have left the log); any that are
 * also in the log are listed once.
 */
export function historyCsv(
  S: Pick<State, "log" | "moods" | "meds">,
  time: (at: number) => string,
  archived: LogEvent[] = [],
): string {
  const key = (e: LogEvent) => JSON.stringify(e);
  const inLog = new Set(S.log.map(key));
  const log = [...S.log, ...archived.filter((e) => !inLog.has(key(e)))];
  const meds = S.meds?.on ? S.meds : undefined;
  const logged = new Set(log.filter((e) => e.t === "mood").map((e) => e.at));
  const entries: { at: number; cells: string[] }[] = [
    ...log.map((e) => ({ at: e.at, cells: row(e, time(e.at)) })),
    ...S.moods.filter((m) => !logged.has(m.at)).map((m) => ({ at: m.at, cells: checkinRow(m, time(m.at), "") })),
    ...(meds ? meds.doses.map((d) => ({ at: d.at, cells: doseRow(d, meds, time(d.at)) })) : []),
  ].sort((a, b) => a.at - b.at);
  const lines = [HEADER, ...entries.map((e) => e.cells)].map((r) => r.map(cell).join(","));
  return "\uFEFF" + lines.map((l) => l + "\r\n").join("");
}

/** How full the log is. When it's full, the oldest entries drop off. */
export const logRoom = (S: Pick<State, "log">) => ({
  used: S.log.length,
  max: KEEP_LOG,
  percent: Math.floor((S.log.length / KEEP_LOG) * 100),
});
