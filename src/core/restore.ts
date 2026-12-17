/**
 * Puts back log entries that sync dropped between Oct 26 and Dec 17, 2026.
 *
 * Merging used to keep only one of the quests (or badges) logged at the same moment, which is how
 * Claude logs several wins in one call. XP was never affected, so this never changes it.
 *
 * The bug leaves a fingerprint: a finished quest whose entry is missing, beside another quest's entry
 * from the very same millisecond. Only those are restored. Anything else that's missing may be missing
 * for a good reason, like being older than the log goes back. A repeating quest doesn't keep when it
 * was done, so its lost entries can't be told apart and stay lost.
 */
import { BADGES } from "./stats";
import type { LogEvent, State } from "./types";

type Entry<T extends LogEvent["t"]> = Extract<LogEvent, { t: T }>;

/** Badges that used to have another name. The log keeps the name a badge had when it was earned. */
const OLD_NAMES: Partial<Record<string, string>> = { "bash-bff": "Bash's Best Friend" };

/** Returns the log with the dropped entries back in place, or the same log if there are none. */
export function restoreDropped(S: Pick<State, "quests" | "badges" | "log">): LogEvent[] {
  const quests = S.log.filter((e): e is Entry<"quest"> => e.t === "quest");
  const badges = S.log.filter((e): e is Entry<"badge"> => e.t === "badge");
  const lost: LogEvent[] = [];

  const questAt = new Map(quests.map((e) => [e.at, e]));
  const logged = new Set(quests.map((e) => `${String(e.id)}:${String(e.at)}`));
  for (const q of S.quests) {
    if (!q.done || q.doneAt === null || logged.has(`${String(q.id)}:${String(q.doneAt)}`)) continue;
    const beside = questAt.get(q.doneAt);
    if (!beside) continue;
    const { at, day, via } = beside;
    lost.push({ t: "quest", at, day, id: q.id, name: q.name, g: q.g, xp: q.xp, ...(via ? { via } : {}) });
  }
  // Entries logged together run newest first, like the rest of the log.
  lost.reverse();

  const badgeAt = new Map(badges.map((e) => [e.at, e]));
  const named = new Set(badges.map((e) => e.name));
  /** Second copies of a renamed badge, added by the first version of this repair (#165). */
  const copies = new Set<string>();
  for (const [id, , name] of BADGES) {
    const old = OLD_NAMES[id];
    if (old !== undefined && named.has(old)) {
      if (named.has(name)) copies.add(name);
      continue;
    }
    const beside = badgeAt.get(S.badges[id] ?? NaN);
    if (beside && !named.has(name)) lost.push({ t: "badge", at: beside.at, day: beside.day, name });
  }

  if (!lost.length && !copies.size) return S.log;
  const kept = S.log.filter((e) => e.t !== "badge" || !copies.has(e.name));
  return [...kept, ...lost].sort((a, b) => b.at - a.at);
}
