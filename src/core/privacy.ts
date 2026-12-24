/**
 * What sync shares with the server, and what stays sealed.
 *
 * Private (encrypted on the device with the sync-code key, src/core/vault.ts): check-ins (mood,
 * extras, notes, pictures), notes from past you, moments (captions, titles, links), which
 * memories were shown, the profile (name, chosen areas), the medicine log, and the drop-box private key. The server stores these as one opaque `vault` string it can't read.
 *
 * Shared (readable by the server): quests, XP, loot, badges, streak days. Push reminders and the
 * Claude connector need them. A check-in Claude logs is locked in the drop box with the account's
 * public key (src/core/inbox.ts, design note 0005), and the device opens it on its next sync. Only an
 * account whose app hasn't made the key pair yet still gets a readable one, until that sync.
 */
import type { MedLog } from "./medicine";
import type { LogEvent, Moment, Mood, Profile, State } from "./types";

type MoodEvent = Extract<LogEvent, { t: "mood" }>;
type Note = NonNullable<State["notes"]>[number];

export const PRIVATE_VERSION = 1;

/** The sealed part of a synced state. */
export interface PrivateBundle {
  v: typeof PRIVATE_VERSION;
  moods: Mood[];
  moodEvents: MoodEvent[];
  notes: Note[];
  moments: Moment[];
  memSeen: string[];
  profile?: Profile;
  /** Check-in XP by day for rolled-up months (design note 0002). */
  checkinXp?: Record<string, number>;
  /** The medicine log (design note 0003). */
  meds?: MedLog;
  /** The private key that opens check-ins Claude logged (design note 0005). */
  inboxPrivate?: JsonWebKey;
}

/** A state as the server holds it: the shared part, plus the sealed private part. */
export type SharedState = State & { vault?: string };

const isMood = (e: LogEvent): e is MoodEvent => e.t === "mood";

/** Splits a state into what the server may read and what gets sealed. */
export function splitState(S: State): { shared: SharedState; secret: PrivateBundle } {
  const secret: PrivateBundle = {
    v: PRIVATE_VERSION,
    moods: S.moods,
    moodEvents: S.log.filter(isMood),
    notes: S.notes ?? [],
    moments: S.moments ?? [],
    memSeen: S.memSeen ?? [],
    ...(S.profile ? { profile: S.profile } : {}),
    ...(S.checkinXp ? { checkinXp: S.checkinXp } : {}),
    ...(S.meds ? { meds: S.meds } : {}),
    ...(S.inboxPrivate ? { inboxPrivate: S.inboxPrivate } : {}),
  };
  const shared: SharedState = {
    ...S,
    moods: [],
    log: S.log.filter((e) => !isMood(e)),
    notes: [],
    moments: [],
    memSeen: [],
  };
  delete shared.vault;
  delete shared.profile;
  delete shared.checkinXp;
  delete shared.meds;
  delete shared.inboxPrivate;
  return { shared, secret };
}

/** Joins two lists, keeping one entry per key (the first seen wins). */
function union<T>(a: T[], b: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of [...a, ...b]) {
    const k = key(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

/**
 * Puts a synced state back together. `secret` is null when there's nothing sealed yet (an older
 * save, or a first sync). Check-ins logged on the server (by Claude) since the last sync are kept.
 */
export function mergeState(shared: SharedState, secret: PrivateBundle | null): State {
  const S: SharedState = { ...shared };
  delete S.vault;
  if (!secret) return S;
  const moods = union(secret.moods, S.moods, (m) => String(m.at)).sort((a, b) => a.at - b.at);
  // Only check-ins can be in both halves, so only they are matched up. Everything else is kept as it is:
  // quests and badges logged together share a time, and matching on it would drop all but one.
  const moodEvents = union(S.log.filter(isMood), secret.moodEvents, (e) => String(e.at));
  const log = [...S.log.filter((e) => !isMood(e)), ...moodEvents].sort((a, b) => b.at - a.at);
  return {
    ...S,
    moods,
    log,
    notes: union(secret.notes, S.notes ?? [], (n) => String(n.at)),
    moments: union(secret.moments, S.moments ?? [], (m) => m.id),
    memSeen: secret.memSeen.length ? secret.memSeen : (S.memSeen ?? []),
    ...((secret.profile ?? S.profile) ? { profile: secret.profile ?? S.profile } : {}),
    ...((secret.checkinXp ?? S.checkinXp) ? { checkinXp: secret.checkinXp ?? S.checkinXp } : {}),
    ...(secret.meds ? { meds: secret.meds } : {}),
    ...((secret.inboxPrivate ?? S.inboxPrivate) ? { inboxPrivate: secret.inboxPrivate ?? S.inboxPrivate } : {}),
  };
}

/** Checks a decrypted bundle has the right shape before trusting it. */
export function isPrivateBundle(x: unknown): x is PrivateBundle {
  const b = x as Partial<PrivateBundle> | null;
  return (
    !!b &&
    b.v === PRIVATE_VERSION &&
    Array.isArray(b.moods) &&
    Array.isArray(b.moodEvents) &&
    Array.isArray(b.notes) &&
    Array.isArray(b.moments) &&
    Array.isArray(b.memSeen)
  );
}
