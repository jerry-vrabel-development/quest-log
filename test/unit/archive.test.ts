import { describe, expect, it } from "vitest";
import {
  addMonth,
  archiveId,
  archivableMonths,
  cleanArchived,
  hasMonth,
  mergeArchives,
  parseArchive,
  splitBackup,
  withArchives,
} from "../../src/core/archive";
import { upgradeState } from "../../src/core/state";
import { MEDIA_ID_RE } from "../../src/worker/media";
import type { LogEvent } from "../../src/core/types";

const q = (day: string, at: number, name = "Walk"): LogEvent => ({
  t: "quest",
  at,
  day,
  id: at,
  name,
  g: "Health",
  xp: 5,
});
const oct = [q("2025-10-02", 2), q("2025-10-01", 1)];
const nov = [q("2025-11-03", 3, "Paint")];

describe("archive files", () => {
  it("are one per year, with entries kept by month, under an id the server accepts", () => {
    expect(archiveId(2025)).toBe("archive-2025");
    expect(MEDIA_ID_RE.test(archiveId(2025))).toBe(true);
    const file = addMonth(addMonth(null, 2025, "2025-10", oct), 2025, "2025-11", nov);
    expect(file).toEqual({ v: 1, year: 2025, months: { "2025-10": oct, "2025-11": nov } });
  });

  it("adding a month again replaces it, so doing it twice is the same as once", () => {
    const once = addMonth(null, 2025, "2025-10", oct);
    expect(addMonth(once, 2025, "2025-10", oct)).toEqual(once);
  });

  it("refuse entries from another month or year", () => {
    expect(() => addMonth(null, 2025, "2025-10", [...oct, ...nov])).toThrow(RangeError);
    expect(() => addMonth(null, 2026, "2025-10", oct)).toThrow(RangeError);
  });

  it("are checked after reading back: every entry has to be there", () => {
    const file = addMonth(null, 2025, "2025-10", oct);
    expect(hasMonth(file, "2025-10", oct)).toBe(true);
    expect(hasMonth(addMonth(null, 2025, "2025-10", oct.slice(0, 1)), "2025-10", oct)).toBe(false);
    expect(hasMonth(file, "2025-11", nov)).toBe(false);
    expect(hasMonth(null, "2025-10", oct)).toBe(false);
  });

  it("from two devices merge without losing a month", () => {
    const a = addMonth(null, 2025, "2025-10", oct);
    const b = addMonth(null, 2025, "2025-11", nov);
    expect(mergeArchives(a, b)?.months).toEqual({ "2025-10": oct, "2025-11": nov });
    // the same month on both: the copy with more entries wins
    const partial = addMonth(null, 2025, "2025-10", oct.slice(0, 1));
    expect(mergeArchives(partial, a)?.months["2025-10"]).toEqual(oct);
    expect(mergeArchives(a, partial)?.months["2025-10"]).toEqual(oct);
    expect(mergeArchives(null, b)).toEqual(b);
    expect(mergeArchives(null, null)).toBeNull();
  });

  it("from anywhere untrusted are parsed carefully", () => {
    const file = addMonth(null, 2025, "2025-10", oct);
    expect(parseArchive(JSON.stringify(file), 2025)).toEqual(file);
    expect(parseArchive("not json", 2025)).toBeNull();
    expect(parseArchive(JSON.stringify(file), 2024)).toBeNull(); // a file for another year
    expect(
      parseArchive(JSON.stringify({ v: 1, year: 2025, months: { "2025-10": "x", "2025-11": nov, bad: [] } }), 2025),
    ).toEqual({
      v: 1,
      year: 2025,
      months: { "2025-11": nov },
    });
  });
});

describe("cleanArchived", () => {
  it("keeps a sorted list of real months, once each", () => {
    expect(cleanArchived(["2025-11", "2025-10", "2025-10", "nope", 3])).toEqual(["2025-10", "2025-11"]);
    expect(cleanArchived("junk")).toEqual([]);
  });

  it("runs when a saved state is upgraded", () => {
    expect(upgradeState({ quests: [], archived: ["2025-10", "x"] }).archived).toEqual(["2025-10"]);
  });
});

describe("archivableMonths", () => {
  it("offers months older than the 12 kept in detail, oldest first, skipping ones already archived", () => {
    const log = [q("2025-11-30", 3), q("2025-12-01", 4), q("2025-10-05", 2), q("2024-12-31", 1)];
    expect(archivableMonths({ log }, "2026-12-18")).toEqual(["2024-12", "2025-10", "2025-11"]);
    expect(archivableMonths({ log, archived: ["2025-10"] }, "2026-12-18")).toEqual(["2024-12", "2025-11"]);
  });
});

describe("backups carry the yearly archive", () => {
  it("are the state plus each year's archive, and come apart again on restore", () => {
    const S = upgradeState({ quests: [], xp: 30, archived: ["2025-10"] });
    const file = addMonth(null, 2025, "2025-10", oct);
    const backup = JSON.parse(JSON.stringify(withArchives(S, [file]))) as unknown;
    const { state, archives } = splitBackup(backup);
    expect(state).toEqual(JSON.parse(JSON.stringify(S)));
    expect(state).not.toHaveProperty("archiveFiles");
    expect(archives).toEqual([file]);
  });

  it("restore an older backup with no archives, and skip any that aren't valid", () => {
    expect(splitBackup({ quests: [] }).archives).toEqual([]);
    const { archives } = splitBackup({
      quests: [],
      archiveFiles: [{ v: 1, year: 2025, months: { "2025-10": oct } }, "junk", { v: 9 }],
    });
    expect(archives.map((a) => a.year)).toEqual([2025]);
  });
});
