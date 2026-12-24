/**
 * A sealed drop box for check-ins Claude logs (design note 0005).
 *
 * The vault key comes from the sync code, which the server never has, so the server can't seal a
 * check-in itself. Instead a device makes an ECDH P-256 key pair once: the public key sits in the
 * readable half (`inboxKey`), the private key in the vault (`inboxPrivate`). The server locks each
 * check-in Claude logs with the public key and keeps only the box; the next device to sync opens it
 * and folds the check-in into the sealed log.
 *
 * Box format (base64): [version: 1][ephemeral public key: 65][IV: 12][AES-256-GCM ciphertext + tag].
 * The key is HKDF-SHA-256 over the ECDH secret, salted with the ephemeral key. The check-in's time
 * is bound in as additional data, so a box can't be moved onto another time.
 */
import type { LogEvent, Mood, State } from "./types";

type MoodEvent = Extract<LogEvent, { t: "mood" }>;

export const INBOX_VERSION = 1;
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const POINT_BYTES = 65;
const IV_BYTES = 12;
const INFO = new TextEncoder().encode("quest-log/inbox/v1");

/** One locked check-in. Only its time, day and XP are readable: the server needs them for XP and streaks. */
export interface InboxItem {
  at: number;
  day: string;
  xp: number;
  box: string;
}

// Browser and Worker type libraries describe WebCrypto a little differently (the Worker one spells
// ECDH's `public` as `$public`); the runtime calls are the same standard ones in both.
type DeriveParams = Parameters<SubtleCrypto["deriveBits"]>[0];
const ecdh = (other: CryptoKey) => ({ name: "ECDH", public: other }) as unknown as DeriveParams;
async function newPair(): Promise<CryptoKeyPair> {
  const pair: unknown = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  return pair as CryptoKeyPair;
}
async function exportJwk(k: CryptoKey): Promise<JsonWebKey> {
  const jwk: unknown = await crypto.subtle.exportKey("jwk", k);
  return jwk as JsonWebKey;
}
async function exportRaw(k: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  const raw: unknown = await crypto.subtle.exportKey("raw", k);
  return new Uint8Array(raw as ArrayBuffer);
}

const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** A new key pair, as JWKs so they can live in state. */
export async function makeInboxKeys(): Promise<{ publicKey: JsonWebKey; privateKey: JsonWebKey }> {
  const pair = await newPair();
  const [publicKey, privateKey] = await Promise.all([exportJwk(pair.publicKey), exportJwk(pair.privateKey)]);
  return { publicKey, privateKey };
}

async function boxKey(secretBits: ArrayBuffer, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", secretBits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: INFO },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const aad = (at: number) => new TextEncoder().encode(String(at));

/** Locks a check-in and its log entry with the account's public key. Runs on the server. */
export async function sealCheckin(publicJwk: JsonWebKey, mood: Mood, event: MoodEvent): Promise<InboxItem> {
  const recipient = await crypto.subtle.importKey("jwk", publicJwk, CURVE, false, []);
  const eph = await newPair();
  const ephRaw = await exportRaw(eph.publicKey);
  const bits = await crypto.subtle.deriveBits(ecdh(recipient), eph.privateKey, 256);
  const key = await boxKey(bits, ephRaw);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify({ mood, event }));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(mood.at) }, key, plain),
  );
  const out = new Uint8Array(1 + POINT_BYTES + IV_BYTES + cipher.length);
  out[0] = INBOX_VERSION;
  out.set(ephRaw, 1);
  out.set(iv, 1 + POINT_BYTES);
  out.set(cipher, 1 + POINT_BYTES + IV_BYTES);
  return { at: mood.at, day: mood.day, xp: event.xp, box: toB64(out) };
}

/** Opens one box. Throws if the key is wrong, or the box or its time was changed. Runs on the device. */
export async function openInboxItem(
  privateJwk: JsonWebKey,
  item: InboxItem,
): Promise<{ mood: Mood; event: MoodEvent }> {
  const bytes = fromB64(item.box);
  if (bytes.length < 1 + POINT_BYTES + IV_BYTES + 16 || bytes[0] !== INBOX_VERSION)
    throw new Error("Not a Quest Log inbox box");
  const ephRaw = bytes.slice(1, 1 + POINT_BYTES);
  const own = await crypto.subtle.importKey("jwk", privateJwk, CURVE, false, ["deriveBits"]);
  const eph = await crypto.subtle.importKey("raw", ephRaw, CURVE, false, []);
  const bits = await crypto.subtle.deriveBits(ecdh(eph), own, 256);
  const key = await boxKey(bits, ephRaw);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(1 + POINT_BYTES, 1 + POINT_BYTES + IV_BYTES), additionalData: aad(item.at) },
    key,
    bytes.slice(1 + POINT_BYTES + IV_BYTES),
  );
  const out = JSON.parse(new TextDecoder().decode(plain)) as {
    mood?: Partial<Mood>;
    event?: { t?: unknown; at?: unknown };
  };
  if (out.mood?.at !== item.at || out.event?.at !== item.at || out.event.t !== "mood")
    throw new Error("Inbox box doesn't match its time");
  return out as { mood: Mood; event: MoodEvent };
}

/**
 * Opens every box it can and folds each check-in into the log, once. A box it can't open stays, so
 * nothing is lost (a device that hasn't got the key yet, or a damaged box). Returns a new state.
 */
export async function foldInbox(S: State, privateJwk: JsonWebKey): Promise<State> {
  if (!S.inbox?.length) {
    const T = { ...S };
    delete T.inbox;
    return T;
  }
  const moods = [...S.moods];
  const log = [...S.log];
  const kept: InboxItem[] = [];
  for (const item of S.inbox) {
    let opened: { mood: Mood; event: MoodEvent };
    try {
      opened = await openInboxItem(privateJwk, item);
    } catch {
      kept.push(item);
      continue;
    }
    if (!moods.some((m) => m.at === opened.mood.at)) moods.push(opened.mood);
    if (!log.some((e) => e.t === "mood" && e.at === opened.event.at)) log.push(opened.event);
  }
  const T: State = { ...S, moods: moods.sort((a, b) => a.at - b.at), log: log.sort((a, b) => b.at - a.at) };
  if (kept.length) T.inbox = kept;
  else delete T.inbox;
  return T;
}

const isInboxItem = (x: unknown): x is InboxItem => {
  const i = x as Partial<InboxItem> | null;
  return (
    !!i &&
    typeof i.at === "number" &&
    Number.isFinite(i.at) &&
    typeof i.day === "string" &&
    typeof i.xp === "number" &&
    typeof i.box === "string"
  );
};

/** An EC P-256 JWK, public or private as asked; anything else is dropped when a state loads. */
export function cleanInboxKey(x: unknown, needPrivate: boolean): JsonWebKey | undefined {
  const k = x as JsonWebKey | null;
  if (
    !k ||
    typeof k !== "object" ||
    k.kty !== "EC" ||
    k.crv !== "P-256" ||
    typeof k.x !== "string" ||
    typeof k.y !== "string"
  )
    return undefined;
  if (needPrivate !== (typeof k.d === "string")) return undefined;
  return k;
}

/** Keeps well-formed boxes only, when a state loads. */
export function cleanInbox(x: unknown): InboxItem[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const items = x.filter(isInboxItem);
  return items.length ? items : undefined;
}
