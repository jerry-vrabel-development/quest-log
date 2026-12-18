/**
 * How much of an account fits on the server. The whole synced state is one row in D1, which takes
 * 2,000,000 bytes at most; this leaves some of that for the row's other columns and for what Claude
 * adds between syncs. It's measured on the stored, packed form (`src/core/pack.ts`).
 */
export const MAX_STATE_BYTES = 1_800_000;
/** The largest upload the Worker will read and pack at all (it unpacks to about this much). */
export const MAX_UPLOAD_BYTES = 10_000_000;
/** From here on, Settings says the room is running out. */
export const ROOM_WARN_PERCENT = 80;

/** Bytes as stored (UTF-8): an emoji is one or two characters but four bytes. */
export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

export const percentUsed = (bytes: number): number => Math.floor((bytes / MAX_STATE_BYTES) * 100);
