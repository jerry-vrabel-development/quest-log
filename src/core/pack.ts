/**
 * The synced record is stored packed: gzip, then base64, behind a prefix so a row saved before packing
 * (plain JSON, starting with "{") still reads. Used by the Worker for D1, and by the app to measure
 * the room it uses, so both count the same bytes (design note 0002).
 */
export const PACK_PREFIX = "gz1:";

/** `bytes` must fill its own buffer (they always do here: fresh from TextEncoder or fromBase64). */
async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Response(bytes.buffer as ArrayBuffer).body;
  if (!source) throw new Error("no body to stream");
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer());
}

const CHUNK = 0x8000;
function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** JSON text → what's stored. Plain ASCII, so its length is its size in bytes. */
export async function packState(text: string): Promise<string> {
  return PACK_PREFIX + toBase64(await through(new TextEncoder().encode(text), new CompressionStream("gzip")));
}

/** What's stored → JSON text. Throws on a damaged row (gzip checks its own CRC) rather than returning garbage. */
export async function unpackState(stored: string): Promise<string> {
  if (!stored.startsWith(PACK_PREFIX)) return stored;
  const bytes = await through(fromBase64(stored.slice(PACK_PREFIX.length)), new DecompressionStream("gzip"));
  return new TextDecoder().decode(bytes);
}
