// The app's REST API: state sync, moment file backup, push subscriptions and the notification outbox.
// Authenticated by the sync code as a bearer token; the server only stores its hash.
import { MAX_STATE_BYTES, MAX_UPLOAD_BYTES, byteLength } from "../core/room";
import { isValidTimeZone } from "../core/dates";
import { revokeGrants } from "./authorize";
import {
  DEFAULT_TZ,
  addSub,
  createUser,
  deleteUserRows,
  enqueue,
  getUpdatedAt,
  getUser,
  removeSub,
  storedState,
  takeOutbox,
  updateUser,
} from "./db";
import { json, noAccount, readJson, userIdFromRequest } from "./http";
import { overLimit, tooMany, type LimitEnv } from "./limits";
import { deleteAllMedia, handleMediaItem, listMedia } from "./media";
import { pushUser, type PushSender } from "./push";

export type ApiEnv = Pick<
  Env,
  "DB" | "MEDIA" | "OAUTH_PROVIDER" | "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_JWK" | "VAPID_SUBJECT"
> &
  LimitEnv;
export interface ApiDeps {
  push: PushSender;
}
type Handler = (req: Request, env: ApiEnv, userId: string, deps: ApiDeps) => Promise<Response>;

interface PutStateBody {
  state?: unknown;
  updatedAt?: unknown;
  tz?: unknown;
  force?: unknown;
  /** Sent only by a device that just turned on sync: make the account if it's missing. */
  create?: unknown;
}

const isPushEndpoint = (s: unknown): s is string => {
  try {
    return typeof s === "string" && s.length < 1000 && new URL(s).protocol === "https:";
  } catch {
    return false;
  }
};

const routes: Partial<Record<string, Handler>> = {
  async "GET /api/state"(_req, env, userId) {
    const user = await getUser(env.DB, userId);
    return user ? json(user) : noAccount();
  },

  async "PUT /api/state"(req, env, userId) {
    const text = await req.text();
    if (byteLength(text) > MAX_UPLOAD_BYTES) return json({ error: "too_large" }, 413);
    let body: PutStateBody | null;
    try {
      body = JSON.parse(text) as PutStateBody | null;
    } catch {
      return json({ error: "bad_json" }, 400);
    }
    const state = body?.state;
    if (
      !body ||
      typeof state !== "object" ||
      state === null ||
      !Array.isArray((state as { quests?: unknown }).quests)
    ) {
      return json({ error: "bad_state" }, 400);
    }
    // The sealed private part (check-ins, notes, moments) is opaque here: stored, never read.
    const sealed = state as { vault?: unknown };
    if (sealed.vault !== undefined && typeof sealed.vault !== "string") return json({ error: "bad_state" }, 400);
    const updatedAt = Number(body.updatedAt) || Date.now();
    const tz = isValidTimeZone(body.tz) ? body.tz : DEFAULT_TZ;
    const existing = await getUpdatedAt(env.DB, userId);
    // Never bring a deleted account back: only turning on sync (with a new code) makes one.
    if (existing === null && body.create !== true) return noAccount();
    if (existing !== null && existing > updatedAt && !body.force) {
      // another device saved something newer: the client should pull first
      return json({ error: "conflict", updatedAt: existing }, 409);
    }
    if (sealed.vault === undefined) {
      // An older app version doesn't know about the sealed part: keep it rather than lose it.
      const prev = (await getUser(env.DB, userId))?.state as { vault?: unknown } | undefined;
      if (typeof prev?.vault === "string") sealed.vault = prev.vault;
    }
    // The limit is on what's stored (packed), so the server and the app count the same bytes.
    const stored = await storedState(body.state);
    if (stored.length > MAX_STATE_BYTES) return json({ error: "too_large" }, 413);
    if (existing === null) await createUser(env.DB, userId, stored, tz, updatedAt);
    else if (!(await updateUser(env.DB, userId, stored, tz, updatedAt))) return noAccount();
    return json({ ok: true, updatedAt });
  },

  async "GET /api/media"(_req, env, userId) {
    return listMedia(env, userId);
  },

  async "POST /api/subscribe"(req, env, userId) {
    const { endpoint } = (await readJson<{ endpoint?: unknown }>(req)) || {};
    if (!isPushEndpoint(endpoint)) return json({ error: "bad_endpoint" }, 400);
    return (await addSub(env.DB, userId, endpoint, Date.now())) ? json({ ok: true }) : noAccount();
  },

  /**
   * Delete my data: everything the server holds for this account, files and Claude's access included.
   * Local data is untouched. The account row goes after the files and grants, so if one of those fails
   * the account is still there to try again. Files are swept twice to catch one uploaded in between.
   */
  async "DELETE /api/account"(_req, env, userId) {
    await revokeGrants(env.OAUTH_PROVIDER, userId);
    let files = await deleteAllMedia(env.MEDIA, userId);
    await deleteUserRows(env.DB, userId);
    files += await deleteAllMedia(env.MEDIA, userId);
    return json({ ok: true, files });
  },

  async "DELETE /api/subscribe"(req, env, userId) {
    const { endpoint } = (await readJson<{ endpoint?: unknown }>(req)) || {};
    if (typeof endpoint !== "string") return json({ error: "bad_endpoint" }, 400);
    await removeSub(env.DB, userId, endpoint);
    return json({ ok: true });
  },

  async "GET /api/outbox"(_req, env, userId) {
    return json({ items: await takeOutbox(env.DB, userId, Date.now()) });
  },

  async "POST /api/test-push"(_req, env, userId, deps) {
    const now = Date.now();
    await enqueue(
      env.DB,
      userId,
      { title: "Quest Log test", body: "Push reminders are working. Go get some loot.", tag: "test-" + now },
      now,
    );
    return json({ ok: true, sent: await deps.push(env, userId) });
  },
};

/** Handles /api/*. `deps` lets tests swap out the network-facing push sender. */
export async function handleApi(req: Request, env: ApiEnv, deps: ApiDeps = { push: pushUser }): Promise<Response> {
  const url = new URL(req.url);
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /api/config") return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY });
  const mediaId = /^\/api\/media\/([^/]+)$/.exec(url.pathname)?.[1];
  const handler = routes[route];
  if (!handler && mediaId === undefined) return json({ error: "not_found" }, 404);
  const userId = await userIdFromRequest(req);
  if (!userId) return json({ error: "unauthorized" }, 401);
  if (await overLimit(env.API_LIMIT, userId)) return tooMany();
  if (mediaId !== undefined && req.method === "PUT" && (await overLimit(env.MEDIA_LIMIT, userId))) return tooMany();
  try {
    if (mediaId !== undefined) return await handleMediaItem(req, env, userId, mediaId);
    if (!handler) return json({ error: "not_found" }, 404);
    return await handler(req, env, userId, deps);
  } catch (err) {
    console.error(err);
    return json({ error: "server_error" }, 500);
  }
}
