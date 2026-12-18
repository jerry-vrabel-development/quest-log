/**
 * Tags on check-ins (#19): short words a person picks for what came with a day, like "went for a walk"
 * or "pain". They live on the check-in itself (in `S.moods` and its log event), so they're sealed
 * with it in sync. There's no separate list: your tags are the ones you've used.
 *
 * Tags match whatever their case ("Pain" and "pain" are one tag); the spelling used most is shown.
 */
import type { LogEvent, Mood, State } from "./types";

export const TAG_MAX = 30;
export const MAX_TAGS = 8;
/** Offered until someone has tags of their own. */
export const STARTER_TAGS = ["slept well", "slept badly", "outside", "with people", "alone", "pain"] as const;

const squeeze = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, TAG_MAX).trim();
const key = (s: string) => s.toLowerCase();

/** Keeps only usable tags from untrusted input: text, trimmed, short, once each, at most MAX_TAGS. */
export function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const tag = squeeze(raw);
    if (!tag || seen.has(key(tag))) continue;
    seen.add(key(tag));
    out.push(tag);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

/** How many check-ins have each tag, keyed by lowercase name, with each spelling's count. */
function tally(moods: readonly Mood[]): Map<string, { n: number; spellings: Map<string, number> }> {
  const counts = new Map<string, { n: number; spellings: Map<string, number> }>();
  for (const m of moods)
    for (const t of m.tags ?? []) {
      const c = counts.get(key(t)) ?? { n: 0, spellings: new Map<string, number>() };
      c.n++;
      c.spellings.set(t, (c.spellings.get(t) ?? 0) + 1);
      counts.set(key(t), c);
    }
  return counts;
}

const byCount = (a: [string, number], b: [string, number]) => b[1] - a[1] || a[0].localeCompare(b[0]);

/** Every tag used, with how many check-ins have it: most used first, then by name. */
export function tagList(S: Pick<State, "moods">): [tag: string, count: number][] {
  return [...tally(S.moods).values()]
    .map(({ n, spellings }): [string, number] => [[...spellings].sort(byCount)[0]?.[0] ?? "", n])
    .sort(byCount);
}

/** A check-in at this or below counts as harder (#19, agreed Dec 17). */
export const HARDER_AT = 4;
/** A check-in at this or above counts as better. */
export const BETTER_AT = 7;
/** A tag shows once it has come up this many times on that side. */
export const PATTERN_MIN = 3;
/** At most this many tags per side. */
export const PATTERN_TOP = 5;

export interface TagPatterns {
  harder: [tag: string, count: number][];
  better: [tag: string, count: number][];
}

/**
 * Which tags come up on harder check-ins (4 or below) and better ones (7 or above), over the whole
 * record. Only counts: it never says what caused what, and never compares one period with another.
 */
export function tagPatterns(S: Pick<State, "moods">): TagPatterns {
  const names = new Map(tagList(S).map(([t]) => [key(t), t]));
  const side = (keep: (v: number) => boolean): [string, number][] =>
    [...tally(S.moods.filter((m) => keep(m.v)))]
      .map(([k, { n }]): [string, number] => [names.get(k) ?? k, n])
      .filter(([, n]) => n >= PATTERN_MIN)
      .sort(byCount)
      .slice(0, PATTERN_TOP);
  return { harder: side((v) => v <= HARDER_AT), better: side((v) => v >= BETTER_AT) };
}

type Tagged = Mood | Extract<LogEvent, { t: "mood" }>;

/** Sets a check-in's tags; an empty list removes the field. */
export function setTags(m: Tagged, tags: string[]): void {
  const clean = cleanTags(tags);
  if (clean.length) m.tags = clean;
  else delete m.tags;
}

/** Changes every check-in with `tag`. Returns how many changed. */
function changeTag(S: State, tag: string, to: (tags: string[]) => string[]): number {
  let changed = 0;
  const has = (m: Tagged) => m.tags?.some((t) => key(t) === key(tag)) ?? false;
  for (const m of S.moods)
    if (has(m)) {
      setTags(m, to(m.tags ?? []));
      changed++;
    }
  for (const e of S.log) if (e.t === "mood" && has(e)) setTags(e, to(e.tags ?? []));
  return changed;
}

/** Renames a tag on every check-in, merging into `to` if it's already there. Returns how many changed. */
export function renameTag(S: State, from: string, to: string): number {
  const name = squeeze(to);
  if (!name) return 0;
  return changeTag(S, from, (tags) => tags.map((t) => (key(t) === key(from) ? name : t)));
}

/** Takes a tag off every check-in. Returns how many changed. */
export const removeTag = (S: State, tag: string): number =>
  changeTag(S, tag, (tags) => tags.filter((t) => key(t) !== key(tag)));
