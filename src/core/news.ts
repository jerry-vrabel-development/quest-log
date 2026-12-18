/**
 * "What's new": a short note shown once to people who already use the app, after a change they'd
 * notice. To announce something, add an entry at the top with a new id; nothing else changes.
 */

export interface News {
  /** Unique and never reused, so each note shows once. */
  id: string;
  title: string;
  body: string;
}

/** Newest first. Only the newest is ever shown. */
export const NEWS: readonly News[] = [
  {
    id: "2026-12-tags",
    title: "New: tags on your check-ins.",
    body: 'Tap a few words for what came with the day, like "went for a walk" or "pain". Journey shows which ones come up on your harder and better days. Rename or remove them in Settings.',
  },
  {
    id: "2026-12-recap",
    title: "New: your year, and a recap from December 26.",
    body: "Journey now sums up the year and all time. From December 26 to January 31 it also has a recap you can open, if you'd like one.",
  },
  {
    id: "2026-12-summaries",
    title: "New: look back at a day, a week or a month.",
    body: "Journey now sums up what you did, with arrows to go further back. The mood chart shows the ups and downs within each day too.",
  },
  {
    id: "2026-11-party",
    title: "New: meet the Party.",
    body: "Each area of life has a companion who hands out its loot: the Healer for health, the Quartermaster for work, the Ranger for pets, and more. See who you've met in the Loot tab.",
  },
  {
    id: "2026-11-trail-loot",
    title: "New: trail loot and titles.",
    body: "Every drop is now a small, real reward you can give yourself, and your level has a title. See yours just above.",
  },
];

/** The note to show, given the id of the last one seen: the newest, unless it was already seen. */
export function newsToShow(seen: string | null, news: readonly News[] = NEWS): News | null {
  const latest = news.at(0);
  return latest && latest.id !== seen ? latest : null;
}
