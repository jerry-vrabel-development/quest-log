import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chronicleBeats, deedKind, monthChapter, tell, weekEntry, type Beats } from "../../src/core/chronicle";
import { COMPANIONS } from "../../src/core/party";
import { WORLDS, type World } from "../../src/core/worlds";
import type { LogEvent, LootItem, Mood, State } from "../../src/core/types";
import { emptyState } from "../helpers/fixtures";

// Wednesday Dec 23, 2026: its week runs Monday Dec 21 to Sunday Dec 27.
const TODAY = "2026-12-23";
const noon = (day: string) => Date.parse(`${day}T18:00:00Z`);
let id = 100;
const done = (day: string, name = "Walk", g = "Health", xp = 10): LogEvent => ({
  t: "quest",
  at: noon(day),
  day,
  id: id++,
  name,
  g,
  xp,
});
const freeze = (day: string): LogEvent => ({ t: "freeze", at: noon(day), day, xp: 2 });
const badge = (day: string, name: string): LogEvent => ({ t: "badge", at: noon(day), day, name });
const mood = (day: string, v: number): Mood => ({ at: noon(day), day, v, s: 10 });
const loot = (day: string, rar: LootItem["rar"], n: string): LootItem => ({ rar, n, d: "", at: noon(day) });
const text = (e: { title: string; paragraphs: string[] }) => [e.title, ...e.paragraphs].join("\n");
/** A foe's name, wherever it falls in a sentence. */
const named = (all: string, foe: string) => all.toLowerCase().includes(foe.toLowerCase());
const fantasy = WORLDS["high-fantasy"];
/** True when one of a kind's lines, with its place filled in, is in the text. */
const fill = (lines: readonly string[], place: string) => ({
  asymmetricMatch: (all: string) => lines.some((l) => all.includes(l.replace("{place}", place))),
});

/** Newest first, like the real log. */
const state = (log: LogEvent[], more: Partial<State> = {}): State =>
  emptyState({ log: [...log].sort((a, b) => b.at - a.at), ...more });

describe("chronicleBeats", () => {
  it("credits each companion with the quests from their areas, most first", () => {
    const S = state([
      done("2026-12-21", "Fix the build", "Programming"),
      done("2026-12-22", "Ship the PR", "Programming"),
      done("2026-12-22", "Walk", "Health"),
      done("2026-12-28", "Next week", "Health"),
    ]);
    const b = chronicleBeats(S, { start: "2026-12-21", end: "2026-12-27" });
    expect(b.quests).toBe(3);
    expect(b.companions).toEqual([
      { id: "artificer", quests: 2 },
      { id: "healer", quests: 1 },
    ]);
    expect(b.wins).toEqual([
      { name: "Fix the build", by: "artificer" },
      { name: "Ship the PR", by: "artificer" },
      { name: "Walk", by: "healer" },
    ]);
  });

  it("counts Frozen? presses as frost and a return after 3+ empty days as fog", () => {
    const S = state([done("2026-12-16"), freeze("2026-12-21"), done("2026-12-21"), freeze("2026-12-22")]);
    const b = chronicleBeats(S, { start: "2026-12-21", end: "2026-12-27" });
    expect(b.frost).toBe(2);
    expect(b.fog).toBe(true);
  });

  it("doesn't call a short break fog", () => {
    const S = state([done("2026-12-18"), done("2026-12-21")]);
    expect(chronicleBeats(S, { start: "2026-12-21", end: "2026-12-27" }).fog).toBe(false);
  });

  it("finds storms only when asked, from heavy check-ins (4 or below)", () => {
    const S = state([done("2026-12-21")], { moods: [mood("2026-12-21", 4), mood("2026-12-22", 5)] });
    const range = { start: "2026-12-21", end: "2026-12-27" };
    expect(chronicleBeats(S, range).storms).toBe(0);
    expect(chronicleBeats(S, range, { storm: true }).storms).toBe(1);
  });

  it("brings badges and the rarest loot of the week", () => {
    const S = state([done("2026-12-21"), badge("2026-12-22", "Comeback Kid")], {
      inv: [loot("2026-12-21", "common", "Trail Marker"), loot("2026-12-22", "epic", "Second Wind")],
    });
    const b = chronicleBeats(S, { start: "2026-12-21", end: "2026-12-27" });
    expect(b.badges).toEqual(["Comeback Kid"]);
    expect(b.loot).toBe("Second Wind");
  });
});

describe("the week's entry", () => {
  it("tells the companions, the foes and the deeds in the world's words", () => {
    const S = state([
      done("2026-12-16"),
      freeze("2026-12-21"),
      done("2026-12-21", "Fix the build", "Programming"),
      done("2026-12-22", "Walk Bash", "Pet"),
    ]);
    const e = weekEntry(S, TODAY);
    expect(e.range).toEqual({ start: "2026-12-21", end: "2026-12-27" });
    const all = text(e);
    expect(all).toContain("Artificer");
    expect(all).toContain("Ranger");
    expect(named(all, fantasy.foes.frost.name)).toBe(true);
    expect(named(all, fantasy.foes.fog.name)).toBe(true);
    // Deeds are told in the world, and the real quests are kept beside the story, not in it.
    expect(all).not.toContain("Fix the build");
    expect(all).toEqual(fill(fantasy.deedLines.fix, "the Brass Forge"));
    expect(all).toEqual(fill(fantasy.deedLines.move, "the Wildwood"));
    expect(e.real).toEqual(["Fix the build", "Walk Bash"]);
  });

  it("makes camp in a quiet week, with no foe and nothing counted against you", () => {
    const e = weekEntry(state([done("2026-12-14")]), TODAY);
    const all = text(e);
    expect(fantasy.camp.some((line) => all.includes(line))).toBe(true);
    expect(all).not.toMatch(/\b0\b|no quests|nothing done/i);
  });

  it("reads the same every time for the same week", () => {
    const S = state([done("2026-12-21"), freeze("2026-12-22")]);
    expect(weekEntry(S, TODAY)).toEqual(weekEntry(S, "2026-12-27"));
  });

  it("goes back a week at a time", () => {
    expect(weekEntry(state([]), TODAY, { back: 1 }).range).toEqual({ start: "2026-12-14", end: "2026-12-20" });
  });
});

describe("deedKind", () => {
  it.each([
    ["Fix the push test", "fix"],
    ["Apply to Exygy", "send"],
    ["Walk Bash", "move"],
    ["Call the landlord", "call"],
    ["Sketch a bird", "make"],
    ["Do the laundry", "clean"],
    ["Ship the drop box", "ship"],
    ["Read a chapter", "learn"],
    ["Pay rent", "money"],
    ["Buy groceries", "gather"],
    ["Cook dinner", "care"],
    ["Something of my own", "other"],
  ])("%s is a %s deed", (name, kind) => {
    expect(deedKind(name)).toBe(kind);
  });
});

describe("the month's chapter", () => {
  it("covers the calendar month and names it", () => {
    const S = state([done("2026-12-01", "Start"), done("2026-12-23", "Finish", "Programming"), freeze("2026-12-10")]);
    const c = monthChapter(S, TODAY);
    expect(c.range).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(c.title).toContain("December 2026");
    const all = text(c);
    expect(c.real).toEqual(["Start", "Finish"]);
    expect(all).not.toContain("Finish");
    expect(named(all, fantasy.foes.frost.name)).toBe(true);
  });
});

describe("the worlds", () => {
  const lines = (w: World) => [
    ...w.openings,
    ...w.camp,
    ...w.closings,
    ...w.titles,
    ...w.together,
    ...w.deeds,
    ...Object.values(w.deedLines).flat(),
    ...w.badge,
    ...w.loot,
    ...Object.values(w.foes).flatMap((f) => [...f.alone, ...f.moving]),
  ];

  it.each(Object.values(WORLDS))("$name has a place and a voice for every companion", (w) => {
    for (const c of COMPANIONS) {
      expect(w.companions[c.id].place.length).toBeGreaterThan(3);
      expect(w.companions[c.id].lines.length).toBeGreaterThanOrEqual(2);
    }
    for (const list of [w.openings, w.camp, w.closings, w.titles, w.together, w.deeds, w.badge, w.loot])
      expect(list.length).toBeGreaterThanOrEqual(2);
  });

  it.each(Object.values(WORLDS))("$name has two ways to tell each kind of deed", (w) => {
    for (const lines of Object.values(w.deedLines)) {
      expect(lines.length).toBeGreaterThanOrEqual(2);
      for (const l of lines) expect(l).toContain("{place}");
    }
  });

  it.each(Object.values(WORLDS))("$name never blames you", (w) => {
    for (const line of lines(w)) expect(line).not.toMatch(/\b(fail\w*|lazy|should have|missed|gave up|lost)\b/i);
  });
});

// Random weeks: some quests in a few areas, Frozen? presses, check-ins, gaps.
const AREAS = ["Health", "Programming", "Pet", "Home", "Work", "Art", "", "Something of my own"];
const DAYS = Array.from({ length: 28 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
const arbState = fc
  .record({
    quests: fc.array(fc.record({ day: fc.constantFrom(...DAYS), g: fc.constantFrom(...AREAS) }), { maxLength: 25 }),
    freezes: fc.array(fc.constantFrom(...DAYS), { maxLength: 6 }),
    moods: fc.array(fc.record({ day: fc.constantFrom(...DAYS), v: fc.integer({ min: 1, max: 10 }) }), {
      maxLength: 15,
    }),
  })
  .map(({ quests, freezes, moods }) =>
    state([...quests.map((q) => done(q.day, `Quest in ${q.g || "none"}`, q.g)), ...freezes.map(freeze)], {
      moods: moods.map((m) => mood(m.day, m.v)),
    }),
  );

describe("chronicle properties", () => {
  it("fills every blank and ends on a closing line", async () => {
    await fc.assert(
      fc.property(arbState, fc.boolean(), (S, storm) => {
        for (const e of [weekEntry(S, TODAY, { storm }), monthChapter(S, TODAY, { storm })]) {
          expect(text(e)).not.toMatch(/[{}]|undefined|NaN/);
          expect(fantasy.closings).toContain(e.paragraphs.at(-1));
          // Every sentence opens with a capital (quest names here have no full stops in them).
          for (const p of [e.title, ...e.paragraphs]) expect(p).not.toMatch(/(^|[.!?] )[a-z]/);
        }
      }),
    );
  });

  it("never puts a quest's real name in the story", async () => {
    await fc.assert(
      fc.property(arbState, (S) => {
        for (const e of [weekEntry(S, TODAY), monthChapter(S, TODAY)]) {
          for (const name of e.real) expect(e.paragraphs.join(" ")).not.toContain(name);
        }
      }),
    );
  });

  it("leaves check-ins out entirely unless storms are on", async () => {
    await fc.assert(
      fc.property(arbState, (S) => {
        expect(weekEntry({ ...S, moods: [] }, TODAY)).toEqual(weekEntry(S, TODAY));
        expect(monthChapter({ ...S, moods: [] }, TODAY)).toEqual(monthChapter(S, TODAY));
      }),
    );
  });

  it("with storms on, never tells a check-in's number: only whether it was heavy", async () => {
    await fc.assert(
      fc.property(arbState, (S) => {
        // Moving every check-in within its side of the line changes nothing.
        const nudged = { ...S, moods: S.moods.map((m) => ({ ...m, v: m.v <= 4 ? 1 : 10 })) };
        expect(weekEntry(nudged, TODAY, { storm: true })).toEqual(weekEntry(S, TODAY, { storm: true }));
      }),
    );
  });

  it("never draws on the medicine log", async () => {
    await fc.assert(
      fc.property(arbState, (S) => {
        // Doses every day, with XP: dose days must not count as active days either.
        const meds = {
          on: true,
          nextId: 2,
          list: [{ id: 1, name: "Secret medicine" }],
          doses: DAYS.map((day) => ({ at: noon(day), day, medId: 1, status: "taken", xp: 5 })),
        } as unknown as State["meds"];
        const withMeds = { ...S, meds };
        expect(text(weekEntry(withMeds, TODAY, { storm: true }))).toBe(text(weekEntry(S, TODAY, { storm: true })));
        expect(text(monthChapter(withMeds, TODAY))).not.toContain("Secret medicine");
      }),
    );
  });
});

describe("tell", () => {
  const quiet: Beats = {
    range: { start: "2026-12-21", end: "2026-12-27" },
    quests: 0,
    companions: [],
    wins: [],
    badges: [],
    loot: null,
    frost: 0,
    fog: false,
    storms: 0,
  };

  it("opens a sentence with a capital even when a companion's name opens the line", () => {
    const world = { ...fantasy, together: ["{names} joined the march as well."] };
    const three = (["artificer", "healer", "ranger"] as const).map((id) => ({ id, quests: 1 }));
    const e = tell({ ...quiet, quests: 3, companions: three }, world, "week");
    expect(e.paragraphs[0]).toContain(" The Ranger joined the march as well.");
  });

  it("shelters from a storm in a week with nothing done, and still ends standing", () => {
    const e = tell({ ...quiet, storms: 2 }, fantasy, "week");
    const all = text(e);
    expect(fantasy.foes.storm.alone.some((l) => all.includes(l.split("{")[0]))).toBe(true);
    expect(fantasy.closings).toContain(e.paragraphs.at(-1));
  });
});
