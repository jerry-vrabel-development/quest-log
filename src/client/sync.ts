/**
 * Device sync and push subscription against the Cloudflare Worker.
 * The sync code is a random 256-bit secret; the server only ever sees it as a bearer token
 * and stores its SHA-256 hash. Conflicts are last-write-wins with a 409 guard.
 */
import { cleanInbox, foldInbox, makeInboxKeys } from "../core/inbox";
import { isPrivateBundle, mergeState, splitState, type SharedState } from "../core/privacy";
import { RECOVERY_FILE, recoveryText } from "../core/recovery";
import { packState } from "../core/pack";
import { ROOM_WARN_PERCENT, percentUsed } from "../core/room";
import type { State } from "../core/types";
import { seal, sha256Hex, unseal, vaultKey } from "../core/vault";
import { processRewards } from "./actions";
import { initAssistant, updateAssistantUI } from "./assistant";
import { DEMO } from "./demo";
import { $, download } from "./dom";
import { hasNotif } from "./reminders";
import { render } from "./render";
import { applyTheme } from "./settings";
import { S, onSave, prefs, saveLocal, setState, today } from "./store";
import { tell, toast } from "./toast";

const SYNC_KEY = "quest-log-sync";
/** Read by the service worker to fetch the push outbox. */
export const CONFIG_CACHE = "quest-log-config";
const PUSH_DEBOUNCE_MS = 1200;
export const CODE_RE = /^[A-Za-z0-9_-]{32,128}$/;

interface SyncSettings {
  code?: string;
  push?: boolean;
  /** A new code whose account isn't on the server yet. Only then may this device make one. */
  fresh?: boolean;
  /** The code was copied or downloaded here, or came from another device, so the app needn't ask. */
  saved?: boolean;
  /** Sync stopped here because the account was deleted from the server. */
  ended?: boolean;
}

export let SYNC: SyncSettings = (() => {
  try {
    return (JSON.parse(prefs.get(SYNC_KEY) || "{}") as SyncSettings | null) ?? {};
  } catch {
    return {};
  }
})();

type SyncStatus = "" | "synced" | "offline" | "error" | "waiting a minute" | "too big to sync";

/** Called after each successful sync with the server, and when sync is turned off. */
const syncListeners: (() => void)[] = [];
export function onSynced(fn: () => void): void {
  syncListeners.push(fn);
}
const synced = () => {
  for (const fn of syncListeners) fn();
};
let syncStatus: SyncStatus = "";
/** How full the account was at the last upload, in percent. */
let roomUsed = 0;
let pushTimer: ReturnType<typeof setTimeout> | undefined;

const onServer = () => location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname);

function saveSync(): void {
  prefs.set(SYNC_KEY, JSON.stringify(SYNC));
  void writeSwConfig();
}

export async function writeSwConfig(): Promise<void> {
  try {
    const c = await caches.open(CONFIG_CACHE);
    await c.put("/__config", new Response(JSON.stringify({ code: SYNC.code || "" })));
  } catch {
    /* Cache API unavailable (file:// or private mode) */
  }
}

/* ---------- the private part of sync, sealed on this device ---------- */

/** Additional data for the sealed state, so it can't be swapped with a sealed file. */
const STATE_AAD = "quest-log/state";

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The state to upload: the shared part, with check-ins, notes and moments sealed into `vault`. */
async function sealedState(code: string): Promise<SharedState> {
  const { shared, secret } = splitState(S);
  const plain = new Uint8Array(new TextEncoder().encode(JSON.stringify(secret)));
  shared.vault = toB64(await seal(await vaultKey(code), STATE_AAD, plain, "application/json"));
  return shared;
}

/** Opens a downloaded state. Null if its sealed part can't be opened (it's then left untouched). */
async function openState(code: string, remote: SharedState): Promise<State | null> {
  if (!remote.vault) return mergeState(remote, null); // saved before encryption: nothing sealed yet
  try {
    const { data } = await unseal(await vaultKey(code), STATE_AAD, fromB64(remote.vault));
    const secret: unknown = JSON.parse(new TextDecoder().decode(data));
    return isPrivateBundle(secret) ? mergeState(remote, secret) : null;
  } catch {
    return null;
  }
}

/** After the server says "too many requests" (429), nothing is sent until this time (#64). */
let pausedUntil = 0;
export const pausedFor = (): number => Math.max(0, pausedUntil - Date.now());

export async function apiFetch(path: string, opts: RequestInit = {}): Promise<Response> {
  if (pausedFor() > 0) {
    // Back off without touching the network: answer as the server would.
    const retry = String(Math.ceil(pausedFor() / 1000));
    return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "retry-after": retry } });
  }
  const headers = new Headers(opts.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  headers.set("Authorization", `Bearer ${SYNC.code ?? ""}`);
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 429) pausedUntil = Date.now() + (Number(res.headers.get("retry-after")) || 60) * 1000;
  return res;
}

/** Waits out a rate limit, then tries the upload again. */
function retryAfterPause(): void {
  setSyncStatus("waiting a minute");
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void pushState(), pausedFor() + 500);
}

function setSyncStatus(s: SyncStatus): void {
  syncStatus = s;
  updateSyncUI();
}

function scheduleSync(): void {
  if (!SYNC.code) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void pushState(), PUSH_DEBOUNCE_MS);
}

/** The server's answer for an account that was deleted (or never existed), as opposed to any other 404. */
async function isGone(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error === "no_account";
}

/** The account was deleted on another device: stop syncing and forget its code. This device keeps its data. */
async function endSync(code: string): Promise<void> {
  if (SYNC.code !== code) return; // already stopped, or on another account by now
  clearTimeout(pushTimer);
  SYNC = { ended: true };
  syncStatus = "";
  saveSync();
  updateSyncUI();
  synced();
  if (!$<HTMLDialogElement>("#settings").open)
    toast("sync", "Sync is off", "That account was deleted. Your quests are still on this device.");
  await dropPush();
}

/** The account is on the server now, so this device may never make it again. */
function settled(code: string): void {
  if (!SYNC.fresh || SYNC.code !== code) return; // a late answer may be about the previous account
  delete SYNC.fresh;
  saveSync();
}

/** The record no longer fits on the server: say so, once unless Settings already shows it. */
function tooBig(): void {
  const already = syncStatus === "too big to sync";
  setSyncStatus("too big to sync");
  if (!already && !$<HTMLDialogElement>("#settings").open)
    toast("sync", "Sync is paused", "Your record is too big to sync. It's safe on this device. See Settings.");
}

/** Drop-box check-ins this device opened; the next upload tells the server to let go of them (design note 0005). */
const inboxDone = new Set<number>();

/**
 * The sealed drop box (design note 0005). Makes the key pair if the account has none yet (never when
 * another device already made one: its private key arrives in the vault), then opens every check-in
 * Claude locked on the server and folds it into the sealed log. Returns whether anything changed.
 */
async function settleInbox(remote: SharedState | null): Promise<boolean> {
  let changed = false;
  if (!S.inboxPrivate && !remote?.inboxKey) {
    const keys = await makeInboxKeys();
    S.inboxKey = keys.publicKey;
    S.inboxPrivate = keys.privateKey;
    changed = true;
  }
  const incoming = cleanInbox(remote?.inbox) ?? [];
  delete S.inbox; // the server keeps the box; this device only ever holds what it opened
  if (S.inboxPrivate && incoming.length) {
    const T = await foldInbox({ ...S, inbox: incoming }, S.inboxPrivate);
    const left = new Set((T.inbox ?? []).map((i) => i.at));
    const opened = incoming.filter((i) => !left.has(i.at)).map((i) => i.at);
    delete T.inbox;
    if (opened.length) {
      setState(T);
      for (const at of opened) inboxDone.add(at);
      changed = true;
    }
  }
  if (changed) {
    S.updatedAt = Date.now();
    saveLocal();
  }
  return changed;
}

/**
 * Uploads local state. A 409 means another device saved newer data, so pull instead.
 * Returns whether the server took it; if not, the status already says why.
 */
export async function pushState(force = false): Promise<boolean> {
  const code = SYNC.code;
  if (!code) return false;
  // A device that hasn't synced yet (just linked) must take the server's copy first, never overwrite it.
  if (!S.updatedAt && !force) {
    await pullState();
    return false;
  }
  try {
    if (SYNC.fresh) await settleInbox(null); // a new account: make the drop-box keys before the first upload
    const state = await sealedState(code);
    const done = [...inboxDone];
    const body = JSON.stringify({
      state,
      updatedAt: S.updatedAt || Date.now(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      force,
      create: SYNC.fresh === true,
      ...(done.length ? { inboxDone: done } : {}),
    });
    const res = await apiFetch("/api/state", { method: "PUT", body });
    if (res.status === 409) {
      await pullState();
      return false;
    }
    if (res.status === 429) {
      retryAfterPause();
      return false;
    }
    if (res.status === 413) {
      tooBig();
      return false;
    }
    if (await isGone(res)) {
      await endSync(code);
      return false;
    }
    if (res.ok) {
      for (const at of done) inboxDone.delete(at);
      settled(code);
      // Measured as the server stores it (packed), so both count the same bytes.
      roomUsed = percentUsed((await packState(JSON.stringify(state))).length);
    }
    setSyncStatus(res.ok ? "synced" : "error");
    return res.ok;
  } catch {
    setSyncStatus("offline");
    return false;
  }
}

/** Downloads server state if it's newer; uploads ours if ours is newer. */
export async function pullState(): Promise<void> {
  const code = SYNC.code;
  if (!code) return;
  try {
    const res = await apiFetch("/api/state");
    if (await isGone(res)) {
      if (SYNC.fresh) {
        // sync was just turned on here: make the account
        if (await pushState(true)) synced();
      } else await endSync(code);
      return;
    }
    if (res.status === 429) {
      retryAfterPause();
      return;
    }
    if (!res.ok) {
      setSyncStatus("error");
      return;
    }
    settled(code);
    const remote = (await res.json()) as { state: SharedState; updatedAt?: number };
    const theirs = remote.updatedAt || 0;
    const ours = S.updatedAt || 0;
    if (theirs > ours) {
      // If the sealed part can't be opened, keep what's here rather than lose private data.
      const opened = await openState(code, remote.state);
      if (!opened) {
        setSyncStatus("error");
        return;
      }
      setState(opened);
      S.updatedAt = theirs;
      saveLocal();
      applyTheme();
      render();
      processRewards();
    }
    // Open Claude's locked check-ins whichever copy was newer, and upload if that changed anything.
    const boxed = await settleInbox(remote.state);
    if (boxed) render();
    if ((boxed || theirs < ours) && !(await pushState())) {
      return; // not uploaded, so not synced
    }
    setSyncStatus("synced");
    synced();
  } catch {
    setSyncStatus("offline");
  }
}

function newCode(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64uToBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function subscribePush(): Promise<boolean> {
  if (!SYNC.code || !("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const { vapidPublicKey } = (await (await fetch("/api/config")).json()) as { vapidPublicKey: string };
    const sub =
      (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(vapidPublicKey) }));
    const res = await apiFetch("/api/subscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) });
    SYNC.push = res.ok;
  } catch (e) {
    console.warn(e);
    SYNC.push = false;
  }
  saveSync();
  updateSyncUI();
  return SYNC.push;
}

/** Ends this browser's push subscription. `tellServer` runs first, while the account can still be named. */
async function dropPush(tellServer?: (endpoint: string) => Promise<unknown>): Promise<void> {
  try {
    // getRegistration() answers at once; `ready` would wait forever where no service worker runs.
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await tellServer?.(sub.endpoint);
    await sub.unsubscribe();
  } catch {
    /* best effort */
  }
}

async function unsubscribePush(): Promise<void> {
  await dropPush((endpoint) => apiFetch("/api/subscribe", { method: "DELETE", body: JSON.stringify({ endpoint }) }));
  SYNC.push = false;
}

/** Starts syncing with a code; `fresh` for a new one, which still has to be saved somewhere. Returns false if no account uses it. */
async function startSync(code: string, fresh = false): Promise<boolean> {
  SYNC = { code, push: false, ...(fresh ? { fresh } : { saved: true }) };
  saveSync();
  await pullState();
  if (SYNC.code !== code) return false;
  if (hasNotif && Notification.permission === "granted") await subscribePush();
  updateSyncUI();
  return true;
}

let account = { code: "", label: "" };
/**
 * A short name for the account, to check that two devices share one. It's the start of the code's hash
 * (the id the server uses), never part of the code itself. Empty until the hash is ready.
 */
function accountLabel(code: string): string {
  if (account.code !== code) {
    const next = { code, label: "" };
    account = next;
    void sha256Hex(code).then((hash) => {
      next.label = hash.slice(0, 6);
      updateSyncUI();
    });
  }
  return account.label;
}

export function updateSyncUI(): void {
  const box = document.querySelector<HTMLElement>("#syncBox");
  if (!box) return;
  box.hidden = DEMO || !onServer();
  const on = !!SYNC.code;
  updateAssistantUI(!box.hidden, on);
  const pushText =
    SYNC.push ? "on"
    : hasNotif && Notification.permission === "granted" ? "not set up"
    : "turn on reminders above";
  const label = SYNC.code ? accountLabel(SYNC.code) : "";
  $("#syncStatus").textContent =
    on ? `On${syncStatus ? " · " + syncStatus : ""}${label ? " · account " + label : ""}. Push reminders: ${pushText}.`
    : SYNC.ended ?
      "Off. That account was deleted from the server, so sync stopped here. Your quests are still on this device. Turn on sync to start a new account."
    : "Off. Turn on to sync devices and get push reminders when the app is closed.";
  const room = $("#syncRoom");
  const full = syncStatus === "too big to sync";
  room.hidden = !on || !(full || roomUsed >= ROOM_WARN_PERCENT);
  room.textContent =
    full ?
      "Everything is safe on this device, but your other devices and your assistant don't get new changes. To keep a copy, press Export next to Back up, below."
    : `${String(roomUsed)}% of the room for sync is used. Everything still syncs.`;
  $("#syncOn").hidden = on;
  $("#syncLink").hidden = on;
  $("#syncCopy").hidden = !on;
  $("#syncDownload").hidden = !on;
  $("#syncSave").hidden = !on || SYNC.saved === true;
  // One of its steps turns sync off, so it stays while it's open.
  const leak = $<HTMLDetailsElement>("#syncLeak");
  leak.hidden = !on && !leak.open;
  $("#syncTest").hidden = !(on && SYNC.push);
  $("#syncOff").hidden = !on;
  $("#syncDelete").hidden = !on;
  if (!on) armDelete(false);
}

/* ---------- delete my data ---------- */

let deleteArmed = false;
function armDelete(armed: boolean): void {
  deleteArmed = armed;
  const btn = document.querySelector<HTMLButtonElement>("#syncDelete");
  if (!btn) return;
  btn.textContent = armed ? "Tap again: delete everything on the server" : "Delete my data from the server";
  btn.classList.toggle("armed", armed);
}

/** Removes this account from the server (state, reminders, backed-up files). This device keeps everything. */
async function deleteServerData(): Promise<void> {
  if (!deleteArmed) {
    armDelete(true);
    return;
  }
  armDelete(false);
  const ok = await apiFetch("/api/account", { method: "DELETE" }).then(
    (res) => res.ok,
    () => false, // offline, or the server didn't answer
  );
  if (!ok) {
    tell(
      "#syncMsg",
      "Couldn't finish deleting, so some data may still be on the server. Check your connection and try again.",
    );
    return;
  }
  await unsubscribePush();
  SYNC = {};
  saveSync();
  updateSyncUI();
  synced();
  tell(
    "#syncMsg",
    "Deleted from the server for good. Sync is off and any connected assistant is cut off. Everything is still here on this device.",
  );
}

/** The code has been copied or downloaded: stop asking. */
function codeSaved(): void {
  SYNC.saved = true;
  saveSync();
  updateSyncUI();
}

export function initSync(): void {
  initAssistant(() => SYNC.code);
  if (DEMO) {
    // The demo never talks to the server, and never touches the service worker's config (shared with the real app).
    $("#syncBox").hidden = true;
    return;
  }
  onSave(scheduleSync);
  $("#syncOn").onclick = async () => {
    await startSync(newCode(), true);
    tell("#syncMsg", "Sync is on. Now save your sync code: copy it or download it.");
  };
  $("#syncLink").onclick = async () => {
    const code = (prompt("Paste the sync code from your other device:") || "").trim();
    if (!CODE_RE.test(code)) {
      if (code) alert("That doesn't look like a sync code.");
      return;
    }
    const before = S.updatedAt;
    S.updatedAt = 0; // let the server copy win
    if (!(await startSync(code))) {
      S.updatedAt ||= before;
      SYNC = {}; // nothing ended here: the code just didn't match
      saveSync();
      updateSyncUI();
      tell("#syncMsg", "No account uses that code. Check it, or it may have been deleted. Nothing here changed.");
      return;
    }
    tell("#syncMsg", "Linked. This device now shares your quests.");
  };
  $("#syncCopy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(SYNC.code || "");
      codeSaved();
      tell(
        "#syncMsg",
        "Code copied. Put it somewhere safe, like a password manager, or paste it into Quest Log on your other device. Keep it private.",
      );
    } catch {
      prompt("Your sync code (keep it private):", SYNC.code);
    }
  };
  $("#syncDownload").onclick = () => {
    if (!SYNC.code) return;
    download(recoveryText(SYNC.code, location.origin, today()), RECOVERY_FILE, "text/plain");
    codeSaved();
    tell("#syncMsg", "Saved to your downloads as " + RECOVERY_FILE + ". Move it somewhere safe and private.");
  };
  $("#syncTest").onclick = async () => {
    const res = await apiFetch("/api/test-push", { method: "POST" });
    const r = res.ok ? ((await res.json()) as { sent?: number }) : null;
    if (r?.sent) tell("#syncMsg", "Test sent. A notification should appear in a few seconds.");
    else tell("#syncMsg", "Test failed. Try turning reminders off and on again.");
  };
  $("#syncDelete").onclick = () => void deleteServerData();
  $("#syncOff").onclick = async () => {
    const unsaved =
      SYNC.saved ? "" : (
        "\n\nYou haven't saved your sync code, and this device will forget it. Without the code you can't open the copy on the server again, or delete it."
      );
    if (!confirm("Turn off sync on this device? Your quests stay here and on the server." + unsaved)) return;
    await unsubscribePush();
    SYNC = {};
    saveSync();
    updateSyncUI();
    synced();
    tell("#syncMsg", "Sync is off on this device. Your quests stay here and on the server.");
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void pullState();
  });
  void writeSwConfig();
}
