import { describe, expect, it } from "vitest";
import {
  BACKUP_EVERY_DAYS,
  SNOOZE_DAYS,
  backupDue,
  backupLine,
  firstDay,
  snoozeUntil,
} from "../../src/core/backupNudge";
import { freshState } from "../../src/core/state";
import type { LogEvent, State } from "../../src/core/types";

const base = { today: "2026-12-19", syncOn: false, lastBackup: null, snoozedUntil: null, firstDay: "2026-10-16" };
const quest = (day: string): LogEvent => ({ t: "quest", at: Date.parse(day), day, id: 1, name: "q", g: "", xp: 5 });

describe("backupDue", () => {
  it("nudges someone without sync who has never backed up, once they've used the app a while", () => {
    expect(backupDue(base)).toBe(true);
  });

  it("waits until someone new has used the app for the backup interval", () => {
    expect(backupDue({ ...base, firstDay: "2026-12-01" })).toBe(false);
    expect(backupDue({ ...base, firstDay: "2026-11-19" })).toBe(true); // exactly 30 days
  });

  it("stays quiet with nothing logged yet", () => {
    expect(backupDue({ ...base, firstDay: null })).toBe(false);
  });

  it("stays quiet with sync on: the cloud copy covers it", () => {
    expect(backupDue({ ...base, syncOn: true })).toBe(false);
  });

  it("counts from the last backup", () => {
    expect(backupDue({ ...base, lastBackup: "2026-12-01" })).toBe(false);
    expect(backupDue({ ...base, lastBackup: "2026-11-19" })).toBe(true);
  });

  it("Not now keeps it away until the snooze ends", () => {
    const until = snoozeUntil("2026-12-19");
    expect(until).toBe("2026-12-26");
    expect(backupDue({ ...base, snoozedUntil: until })).toBe(false);
    expect(backupDue({ ...base, today: "2026-12-25", snoozedUntil: until })).toBe(false);
    expect(backupDue({ ...base, today: "2026-12-26", snoozedUntil: until })).toBe(true);
  });

  it("uses a month for the interval and a week for the snooze", () => {
    expect(BACKUP_EVERY_DAYS).toBe(30);
    expect(SNOOZE_DAYS).toBe(7);
  });
});

describe("firstDay", () => {
  it("is null with nothing logged", () => {
    expect(firstDay(freshState("2026-12-19"))).toBeNull();
  });

  it("is the earliest entry in the log", () => {
    const S: State = { ...freshState("2026-12-19"), log: [quest("2026-11-02"), quest("2026-10-16")] };
    expect(firstDay(S)).toBe("2026-10-16");
  });

  it("counts months that already left the log for the archive", () => {
    const S: State = { ...freshState("2026-12-19"), log: [quest("2026-11-02")], archived: ["2025-01", "2025-03"] };
    expect(firstDay(S)).toBe("2025-01-01");
  });
});

describe("backupLine", () => {
  it("says there's no backup yet", () => {
    expect(backupLine("2026-12-19", null)).toBe(
      "Your quests are saved only on this device, with no backup yet. A backup file keeps them safe if anything happens to it.",
    );
  });

  it("says how long ago the last one was", () => {
    expect(backupLine("2026-12-19", "2026-11-15")).toBe(
      "Your quests are saved only on this device, and the last backup was 34 days ago. A new one keeps everything since then safe.",
    );
  });
});
