// Data access for D1. Every SQL statement the Worker runs lives here.
import { packState, unpackState } from "../core/pack";
import type { State } from "../core/types";

export const DEFAULT_TZ = "America/Chicago";
const OUTBOX_KEEP_MS = 7 * 86_400_000;
const SENT_KEEP_MS = 30 * 86_400_000;

interface UserRow {
  id: string;
  state: string;
  tz: string | null;
  updated_at: number;
}

export interface Notice {
  title: string;
  body: string;
  tag: string;
}

export interface StoredUser {
  state: State;
  updatedAt: number;
  tz: string;
}

/**
 * Ends an INSERT ... SELECT so it adds nothing once the account (?2) is deleted: work already under way
 * when someone deletes their data can't leave any of it behind.
 */
const IF_ACCOUNT = "WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2)";

/* ---------- users ---------- */

export async function userExists(db: D1Database, userId: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM users WHERE id = ?").bind(userId).first());
}

export async function getUser(db: D1Database, userId: string): Promise<StoredUser | null> {
  const row = await db
    .prepare("SELECT state, updated_at, tz FROM users WHERE id = ?")
    .bind(userId)
    .first<Omit<UserRow, "id">>();
  return row ?
      { state: JSON.parse(await unpackState(row.state)) as State, updatedAt: row.updated_at, tz: row.tz || DEFAULT_TZ }
    : null;
}

export async function getUpdatedAt(db: D1Database, userId: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT updated_at FROM users WHERE id = ?")
    .bind(userId)
    .first<Pick<UserRow, "updated_at">>();
  return row ? row.updated_at : null;
}

/** What a state is stored as. Check its length against MAX_STATE_BYTES before saving. */
export const storedState = (state: unknown): Promise<string> => packState(JSON.stringify(state));

/** Saves to an account that exists. Returns false (and stores nothing) if it was deleted. */
export async function updateUser(
  db: D1Database,
  userId: string,
  stored: string,
  tz: string,
  updatedAt: number,
): Promise<boolean> {
  const r = await db
    .prepare("UPDATE users SET state = ?2, tz = ?3, updated_at = ?4 WHERE id = ?1")
    .bind(userId, stored, tz, updatedAt)
    .run();
  return r.meta.changes > 0;
}

/** Saves a state, making the account if it's new. Only for a device that just turned on sync. */
export async function createUser(
  db: D1Database,
  userId: string,
  stored: string,
  tz: string,
  updatedAt: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO users (id, state, tz, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(id) DO UPDATE SET state = ?2, tz = ?3, updated_at = ?4`,
    )
    .bind(userId, stored, tz, updatedAt)
    .run();
}

/** Users with at least one push subscription (the only ones the cron needs to look at), state as JSON text. */
export async function usersWithPush(db: D1Database): Promise<Omit<UserRow, "updated_at">[]> {
  const { results } = await db
    .prepare("SELECT u.id, u.state, u.tz FROM users u WHERE EXISTS (SELECT 1 FROM subs s WHERE s.user_id = u.id)")
    .all<Omit<UserRow, "updated_at">>();
  const out: Omit<UserRow, "updated_at">[] = [];
  for (const r of results) {
    try {
      out.push({ ...r, state: await unpackState(r.state) });
    } catch {
      // a damaged row is skipped, as one that won't parse already is
    }
  }
  return out;
}

/* ---------- push subscriptions ---------- */

/** Returns false if the account doesn't exist. */
export async function addSub(db: D1Database, userId: string, endpoint: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO subs (endpoint, user_id, created_at) SELECT ?1, ?2, ?3 ${IF_ACCOUNT}
       ON CONFLICT(endpoint) DO UPDATE SET user_id = ?2`,
    )
    .bind(endpoint, userId, now)
    .run();
  return r.meta.changes > 0;
}

export async function removeSub(db: D1Database, userId: string, endpoint: string): Promise<void> {
  await db.prepare("DELETE FROM subs WHERE endpoint = ? AND user_id = ?").bind(endpoint, userId).run();
}

export async function dropSub(db: D1Database, endpoint: string): Promise<void> {
  await db.prepare("DELETE FROM subs WHERE endpoint = ?").bind(endpoint).run();
}

export async function subsFor(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT endpoint FROM subs WHERE user_id = ?")
    .bind(userId)
    .all<{ endpoint: string }>();
  return results.map((r) => r.endpoint);
}

/* ---------- reminders sent + outbox ---------- */

/** Records that a reminder went out. Returns false if it was already recorded, or the account is gone. */
export async function markSent(db: D1Database, userId: string, key: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(`INSERT OR IGNORE INTO sent (key, user_id, at) SELECT ?1, ?2, ?3 ${IF_ACCOUNT}`)
    .bind(key, userId, now)
    .run();
  return r.meta.changes > 0;
}

export async function pruneSent(db: D1Database, now: number): Promise<void> {
  await db
    .prepare("DELETE FROM sent WHERE at < ?")
    .bind(now - SENT_KEEP_MS)
    .run();
}

export async function enqueue(
  db: D1Database,
  userId: string,
  { title, body, tag }: Notice,
  now: number,
): Promise<void> {
  await db
    .prepare(`INSERT INTO outbox (title, user_id, body, tag, created_at) SELECT ?1, ?2, ?3, ?4, ?5 ${IF_ACCOUNT}`)
    .bind(title, userId, body, tag, now)
    .run();
}

/** Takes up to 10 waiting notifications, marks them delivered and prunes old rows. */
export async function takeOutbox(db: D1Database, userId: string, now: number): Promise<(Notice & { id: number })[]> {
  const { results } = await db
    .prepare("SELECT id, title, body, tag FROM outbox WHERE user_id = ? AND delivered = 0 ORDER BY id LIMIT 10")
    .bind(userId)
    .all<Notice & { id: number }>();
  if (results.length) {
    await db
      .prepare(`UPDATE outbox SET delivered = 1 WHERE user_id = ? AND id IN (${results.map(() => "?").join(",")})`)
      .bind(userId, ...results.map((r) => r.id))
      .run();
  }
  await db
    .prepare("DELETE FROM outbox WHERE created_at < ?")
    .bind(now - OUTBOX_KEEP_MS)
    .run();
  return results;
}

/* ---------- backed-up files ---------- */

/** Records a stored file. Returns false if the account doesn't exist. */
export async function recordMedia(
  db: D1Database,
  userId: string,
  id: string,
  size: number,
  now: number,
): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO media (id, user_id, size, created_at) SELECT ?1, ?2, ?3, ?4 ${IF_ACCOUNT}
       ON CONFLICT (user_id, id) DO UPDATE SET size = excluded.size, created_at = excluded.created_at`,
    )
    .bind(id, userId, size, now)
    .run();
  return r.meta.changes > 0;
}

/* ---------- account deletion ---------- */

/** Every table that holds anything about a user. Media files in R2 are removed separately. */
const USER_TABLES = [
  ["users", "id"],
  ["subs", "user_id"],
  ["sent", "user_id"],
  ["outbox", "user_id"],
  ["media", "user_id"],
] as const;

/** Removes every row about a user. */
export async function deleteUserRows(db: D1Database, userId: string): Promise<void> {
  for (const [table, col] of USER_TABLES) await db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).bind(userId).run();
}
