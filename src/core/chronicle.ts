/**
 * The Chronicle (#85, design note 0006): your record retold as a story, in a world you pick. A
 * short entry for each week (Monday to Sunday) and a chapter for each month.
 *
 * Two steps, both pure: `chronicleBeats` reads what happened (the companions you worked with, your
 * wins, and the foes you faced), and `tell` puts it in a world's words (worlds.ts). Nothing is
 * stored: an entry is made from the record whenever it's shown, and a week reads the same each
 * time until something in it changes.
 *
 * The struggle stays in, as foes that try to stop the quest, never as the reader's fault:
 * - frost: each press of Frozen?;
 * - fog: coming back after 3 or more days with nothing done;
 * - storm: days with a heavy check-in (4 or below). Only with `storm: true`, which only the device
 *   can give (check-ins are sealed), and only whether a day was heavy, never a number.
 * The medicine log, check-in notes and private notes never reach the story.
 */
import { daysBetween, localYmd } from "./dates";
import { COMPANIONS, companionFor, type CompanionId } from "./party";
import { badgeEvents, dayTotals, winsIn } from "./rollup";
import { runs } from "./streaks";
import { summaryRange, type DateRange } from "./summary";
import { RARITIES, type LootItem, type State } from "./types";
import { worldById, type DeedKind, type World } from "./worlds";

/** A check-in this low or lower makes a stormy day. */
export const STORM_AT = 4;
/** Coming back after this many days or more with nothing done walks out of the fog. */
export const FOG_DAYS = 3;

export interface Beats {
  range: DateRange;
  quests: number;
  /** Companions by the quests done in their areas, most first. */
  companions: { id: CompanionId; quests: number }[];
  /** One-off wins, biggest first (routines left out, like the recap), with whose area they're in. */
  wins: { name: string; by: CompanionId }[];
  badges: string[];
  /** The rarest item found, if any. */
  loot: string | null;
  /** Presses of Frozen?. */
  frost: number;
  /** Whether you came back after FOG_DAYS or more empty days. */
  fog: boolean;
  /** Days with a heavy check-in; 0 unless storms are on. */
  storms: number;
}

export interface ChronicleOptions {
  /** Let heavy check-ins into the story. Device only. */
  storm?: boolean;
  world?: string;
  /** The user's time zone; leave it out on their own device. */
  tz?: string;
}

export interface Entry {
  kind: "week" | "month";
  range: DateRange;
  title: string;
  narrator: string;
  paragraphs: string[];
  /** The real quests behind the deeds, in the same order: kept beside the story, never in it. */
  real: string[];
}

/** Words that tell what kind of deed a quest was, matched against the words of its name in order. */
const DEED_WORDS: Record<Exclude<DeedKind, "other">, readonly string[]> = {
  fix: ["fix", "repair", "debug", "mend", "patch", "solve", "troubleshoot"],
  send: ["apply", "submit", "send", "email", "mail", "post", "file"],
  move: ["walk", "run", "jog", "hike", "exercise", "workout", "gym", "stretch", "yoga", "swim", "bike", "train"],
  call: ["call", "text", "message", "phone", "reply", "contact", "meet", "visit", "invite"],
  make: ["write", "draft", "sketch", "draw", "paint", "build", "create", "design", "record", "compose", "play"],
  clean: ["clean", "tidy", "wash", "laundry", "dishes", "vacuum", "sweep", "organize", "declutter", "sort"],
  ship: ["ship", "finish", "release", "deploy", "launch", "publish", "merge", "complete"],
  learn: ["learn", "read", "study", "research", "practice", "review"],
  money: ["pay", "budget", "save", "invoice", "bank", "tax", "taxes"],
  gather: ["buy", "shop", "groceries", "order", "pick", "get"],
  care: ["cook", "eat", "sleep", "rest", "shower", "brush", "feed", "groom"],
};
const BY_WORD = new Map(
  Object.entries(DEED_WORDS).flatMap(([kind, ws]) => ws.map((w) => [w, kind as DeedKind] as const)),
);

/** What kind of deed a quest was, from the first telling word in its name ("Apply to Exygy" → send). */
export function deedKind(name: string): DeedKind {
  for (const w of name.toLowerCase().split(/[^a-z]+/)) {
    const kind = BY_WORD.get(w);
    if (kind) return kind;
  }
  return "other";
}

const rank = (i: LootItem) => RARITIES.indexOf(i.rar) * 1e15 + i.at;
const ORDER = new Map(COMPANIONS.map((c, i) => [c.id, i]));

/** What happened in a range, as the story needs it. */
export function chronicleBeats(S: State, range: DateRange, opts: ChronicleOptions = {}): Beats {
  const within = (day: string) => day >= range.start && day <= range.end;
  const totals = dayTotals(S);

  const byCompanion = new Map<CompanionId, number>();
  let quests = 0;
  let frost = 0;
  for (const [day, t] of totals) {
    if (!within(day)) continue;
    quests += t.quests;
    frost += t.freezes;
    for (const [area, n] of Object.entries(t.areas)) {
      const id = companionFor(area).id;
      byCompanion.set(id, (byCompanion.get(id) ?? 0) + n);
    }
  }

  // Active means a quest done or Frozen? pressed: not XP, so check-ins and doses never move the fog.
  const active = [...totals].filter(([, t]) => t.quests > 0 || t.freezes > 0).map(([day]) => day);
  const fog = runs(active).some(
    (r, i, all) => i > 0 && within(r.start) && daysBetween(all[i - 1].end, r.start) - 1 >= FOG_DAYS,
  );

  const heavy = new Set(S.moods.filter((m) => within(m.day) && m.v <= STORM_AT).map((m) => m.day));

  const best = S.inv
    .filter((i) => within(localYmd(i.at, opts.tz)))
    .reduce<LootItem | null>((a, i) => (a && rank(a) >= rank(i) ? a : i), null);

  return {
    range,
    quests,
    companions: [...byCompanion]
      .map(([id, n]) => ({ id, quests: n }))
      .sort((a, b) => b.quests - a.quests || (ORDER.get(a.id) ?? 0) - (ORDER.get(b.id) ?? 0)),
    wins: [...new Map(winsIn(S, range.start, range.end).wins.map((w) => [w.name, companionFor(w.g).id])).entries()].map(
      ([name, by]) => ({ name, by }),
    ),
    badges: badgeEvents(S)
      .filter((b) => within(b.day))
      .map((b) => b.name)
      .reverse(),
    loot: best?.n ?? null,
    frost,
    fog,
    storms: opts.storm ? heavy.size : 0,
  };
}

/** mulberry32, seeded from text, so the same week picks the same lines. */
function seeded(key: string): () => number {
  let a = 0;
  for (let i = 0; i < key.length; i++) a = (Math.imul(a, 31) + key.charCodeAt(i)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"}`;
const times = (n: number) =>
  n === 1 ? "once"
  : n === 2 ? "twice"
  : `${String(n)} times`;
/** "a", "a and b", "a, b and c". */
export const listOf = (xs: readonly string[]): string =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
/** Fills the blanks; a line that opens with one ("{names} joined…") still opens with a capital. */
const fill = (line: string, blanks: Record<string, string>) => {
  const out = line.replace(/\{(\w+)\}/g, (all, key: string) => blanks[key] ?? all);
  return out.charAt(0).toUpperCase() + out.slice(1);
};
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const name = (id: CompanionId) => (COMPANIONS.find((c) => c.id === id)?.name ?? "").replace(/^The /, "the ");

/** Puts the beats into a world's words. */
export function tell(b: Beats, world: World, kind: Entry["kind"]): Entry {
  const rng = seeded(`${world.id}|${kind}|${b.range.start}`);
  const pick = (lines: readonly string[]) => lines[Math.floor(rng() * lines.length)];
  const shown = kind === "week" ? 2 : 3;
  const wins = kind === "week" ? 3 : 5;

  const first = [pick(world.openings)];
  if (b.quests > 0) {
    for (const c of b.companions.slice(0, shown))
      first.push(fill(pick(world.companions[c.id].lines), { quests: plural(c.quests, "quest") }));
    const rest = b.companions.slice(shown).map((c) => name(c.id));
    if (rest.length) first.push(fill(pick(world.together), { names: listOf(rest) }));
  } else first.push(pick(world.camp));

  const side = b.quests > 0 ? "moving" : "alone";
  const foes: string[] = [];
  if (b.fog) foes.push(pick(world.foes.fog[side]));
  if (b.frost) foes.push(fill(pick(world.foes.frost[side]), { times: times(b.frost) }));
  if (b.storms) foes.push(pick(world.foes.storm[side]));

  const told = b.wins.slice(0, wins);
  const said = told.map((w) => fill(pick(world.deedLines[deedKind(w.name)]), { place: world.companions[w.by].place }));
  const deeds: string[] = [];
  // fill() capitalizes a line's start, so the deeds are filled in after "you", not on their own.
  if (told.length) deeds.push(fill(pick(world.deeds), { deeds: listOf([...new Set(said.map(lower))]) }));
  if (b.badges.length) deeds.push(fill(pick(world.badge), { badge: listOf(b.badges) }));
  if (b.loot) deeds.push(fill(pick(world.loot), { loot: b.loot }));

  const place = world.companions[b.companions[0]?.id ?? "guide"].place;
  let title = fill(pick(world.titles), { place });
  if (kind === "month") {
    const [year, month] = b.range.start.split("-");
    title = `${MONTHS[Number(month) - 1]} ${year}: ${title}`;
  }

  return {
    kind,
    range: b.range,
    title,
    narrator: world.narrator,
    paragraphs: [first.join(" "), foes.join(" "), deeds.join(" "), pick(world.closings)].filter(Boolean),
    real: told.map((w) => w.name),
  };
}

/** The entry for the week (Monday to Sunday) holding `today`, or the one `back` weeks before it. */
export function weekEntry(S: State, today: string, opts: ChronicleOptions & { back?: number } = {}): Entry {
  const range = summaryRange("week", today, opts.back ?? 0);
  return tell(chronicleBeats(S, range, opts), worldById(opts.world), "week");
}

/** The chapter for the month holding `today`, or the one `back` months before it. */
export function monthChapter(S: State, today: string, opts: ChronicleOptions & { back?: number } = {}): Entry {
  const range = summaryRange("month", today, opts.back ?? 0);
  return tell(chronicleBeats(S, range, opts), worldById(opts.world), "month");
}
