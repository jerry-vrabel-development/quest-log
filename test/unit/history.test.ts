import { describe, expect, it } from "vitest";
import { historyCsv, logRoom } from "../../src/core/history";
import { KEEP_LOG } from "../../src/core/rules";
import type { LogEvent, State } from "../../src/core/types";
import { emptyState } from "../helpers/fixtures";

const time = (at: number) => `t${String(at)}`;
/** The CSV as rows of cells, without the byte-order mark (a simple parser for these tests). */
function rows(csv: string): string[][] {
  expect(csv.startsWith("\uFEFF")).toBe(true);
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const text = csv.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
      i++;
    } else cell += c;
  }
  return out;
}

function sample(): State {
  const S = emptyState();
  S.log = [
    { t: "badge", at: 4, day: "2026-12-03", name: "Best Friend" },
    { t: "freeze", at: 3, day: "2026-12-02", xp: 5, step: "Drink a glass of water" },
    {
      t: "mood",
      at: 2,
      day: "2026-12-02",
      v: 3,
      s: 10,
      note: 'rough, "very"',
      xp: 5,
      energy: 2,
      tags: ["pain", "alone"],
      via: "claude",
    },
    { t: "quest", at: 1, day: "2026-12-01", id: 1, name: "Walk", g: "Health", xp: 15 },
  ];
  S.moods = [{ at: 2, day: "2026-12-02", v: 3, s: 10, note: 'rough, "very"', energy: 2, tags: ["pain", "alone"] }];
  return S;
}

describe("historyCsv", () => {
  it("lists every entry oldest first, with a header row a spreadsheet understands", () => {
    expect(rows(historyCsv(sample(), time))).toEqual([
      ["Date", "Time", "Type", "What", "Area", "XP", "Mood", "Tags", "Details", "Note", "Via"],
      ["2026-12-01", "t1", "Quest", "Walk", "Health", "15", "", "", "", "", ""],
      [
        "2026-12-02",
        "t2",
        "Check-in",
        "Mood 3 out of 10",
        "",
        "5",
        "3",
        "pain; alone",
        "Energy: Low",
        'rough, "very"',
        "claude",
      ],
      ["2026-12-02", "t3", "Freeze broken", "Drink a glass of water", "", "5", "", "", "", "", ""],
      ["2026-12-03", "t4", "Badge", "Best Friend", "", "", "", "", "", "", ""],
    ]);
  });

  it("keeps check-ins that have already left the log", () => {
    const S = sample();
    S.moods.push({ at: 0, day: "2026-11-30", v: 8, s: 10, note: "" });
    const all = rows(historyCsv(S, time));
    expect(all[1]).toEqual(["2026-11-30", "t0", "Check-in", "Mood 8 out of 10", "", "", "8", "", "", "", ""]);
    expect(all.filter((r) => r[2] === "Check-in")).toHaveLength(2);
  });

  it("never lets a cell run as a spreadsheet formula", () => {
    const S = emptyState();
    S.log = [
      { t: "quest", at: 2, day: "2026-12-01", id: 1, name: "=HYPERLINK(1)", g: "+x", xp: 15 },
      { t: "quest", at: 1, day: "2026-12-01", id: 2, name: "-2", g: "@home", xp: 15 },
    ];
    const cells = rows(historyCsv(S, time)).slice(1);
    expect(cells.map((r) => [r[3], r[4]])).toEqual([
      ["'-2", "'@home"],
      ["'=HYPERLINK(1)", "'+x"],
    ]);
  });

  it("is just the header with nothing logged", () => {
    expect(rows(historyCsv(emptyState(), time))).toHaveLength(1);
  });
});

describe("logRoom", () => {
  it("says how full the log is", () => {
    const S = emptyState();
    expect(logRoom(S)).toEqual({ used: 0, max: KEEP_LOG, percent: 0 });
    const n = (KEEP_LOG * 4) / 5;
    S.log = Array.from({ length: n }, (_, i) => ({ t: "badge" as const, at: i, day: "2026-12-01", name: "x" }));
    expect(logRoom(S)).toEqual({ used: n, max: KEEP_LOG, percent: 80 });
  });
});

describe("historyCsv with the yearly archive (before trimming ships)", () => {
  it("includes archived months that have left the log, once each, oldest first", () => {
    const S = sample();
    const old: LogEvent[] = [
      { t: "quest", at: -2, day: "2025-01-15", id: 9, name: "Old win", g: "Home", xp: 25 },
      { t: "mood", at: -1, day: "2025-01-20", v: 6, s: 10, note: "", xp: 5 },
    ];
    S.moods.push({ at: -1, day: "2025-01-20", v: 6, s: 10, note: "" });
    const all = rows(historyCsv(S, time, [...old, ...S.log])); // the log's own entries aren't repeated
    expect(all.map((r) => r[3])).toEqual([
      "What",
      "Old win",
      "Mood 6 out of 10",
      "Walk",
      "Mood 3 out of 10",
      "Drink a glass of water",
      "Best Friend",
    ]);
  });
});

describe("historyCsv: medicine doses (design note 0003, part 6)", () => {
  function withMeds(on: boolean): State {
    const S = sample();
    S.meds = {
      on,
      nextId: 3,
      list: [
        {
          id: 1,
          name: "Lisinopril",
          dose: "10 mg",
          kind: "scheduled",
          times: ["08:00"],
          repeat: "daily",
          active: true,
          since: "2026-12-01",
        },
        { id: 2, name: "=Aspirin", kind: "asNeeded", active: true, since: "2026-12-01" },
      ],
      doses: [
        { at: 5, day: "2026-12-03", medId: 1, status: "taken", slot: "08:00", xp: 5, note: "with food" },
        { at: 6, day: "2026-12-04", medId: 1, status: "skipped", slot: "08:00" },
        { at: 1.5, day: "2026-12-01", medId: 2, status: "taken" },
        { at: 7, day: "2026-12-05", medId: 9, status: "taken" },
      ],
    };
    return S;
  }

  it("adds a row per dose, in time order, while the log is on", () => {
    const r = rows(historyCsv(withMeds(true), time)).filter((x) => x[2] === "Medicine");
    expect(r).toEqual([
      ["2026-12-01", "t1.5", "Medicine", "'=Aspirin", "", "", "", "", "Taken · as needed", "", ""],
      ["2026-12-03", "t5", "Medicine", "Lisinopril · 10 mg", "", "5", "", "", "Taken · for 8:00 AM", "with food", ""],
      ["2026-12-04", "t6", "Medicine", "Lisinopril · 10 mg", "", "", "", "", "Skipped · for 8:00 AM", "", ""],
      ["2026-12-05", "t7", "Medicine", "A medicine no longer on the list", "", "", "", "", "Taken · as needed", "", ""],
    ]);
    const all = rows(historyCsv(withMeds(true), time)).map((x) => x[1]);
    expect(all.slice(1)).toEqual(["t1", "t1.5", "t2", "t3", "t4", "t5", "t6", "t7"]);
  });

  it("leaves doses out while the log is off, though they're kept", () => {
    const csv = historyCsv(withMeds(false), time);
    expect(csv).not.toContain("Medicine");
    expect(csv).not.toContain("Lisinopril");
  });
});
