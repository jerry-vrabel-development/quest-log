/**
 * The yearly archive on this device (design note 0002). Months older than the ones kept in detail
 * are copied into one file per year: in IndexedDB next to moment files, and with sync, sealed with
 * the vault key and stored in the cloud like them. A month counts as archived only once every copy
 * has been read back and holds all its entries. Then, and only then, the month leaves the log
 * (compactMonth): kept as a rollup, with its check-in XP sealed.
 */
import {
  addMonth,
  archiveId,
  archivableMonths,
  cleanArchived,
  hasMonth,
  mergeArchives,
  monthEntries,
  parseArchive,
  type ArchiveFile,
} from "../core/archive";
import { compactMonth, detailStart, monthOf } from "../core/rollup";
import { seal, unseal, vaultKey } from "../core/vault";
import { getMedia, saveMedia } from "./media";
import { render } from "./render";
import { S, save, today } from "./store";
import { SYNC, apiFetch, onSynced } from "./sync";

const TYPE = "application/json";

async function readLocal(year: number): Promise<ArchiveFile | null> {
  const blob = await getMedia(archiveId(year));
  return blob ? parseArchive(await blob.text(), year) : null;
}

/** The cloud copy, or null if there's none. Throws when the server can't be reached. */
async function readRemote(key: CryptoKey, year: number): Promise<ArchiveFile | null> {
  const id = archiveId(year);
  const res = await apiFetch(`/api/media/${id}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`archive ${String(res.status)}`);
  const { data } = await unseal(key, id, new Uint8Array(await res.arrayBuffer()));
  return parseArchive(new TextDecoder().decode(data), year);
}

async function writeRemote(key: CryptoKey, file: ArchiveFile): Promise<boolean> {
  const id = archiveId(file.year);
  const body = await seal(key, id, new TextEncoder().encode(JSON.stringify(file)), TYPE);
  const res = await apiFetch(`/api/media/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body,
  });
  return res.ok;
}

/** Copies one month into its year's file everywhere it belongs. True once every copy checks out. */
async function archiveMonth(month: string, key: CryptoKey | null): Promise<boolean> {
  const year = Number(month.slice(0, 4));
  const entries = monthEntries(S, month);
  // Start from every copy there is, so another device's months are never overwritten.
  const remote = key ? await readRemote(key, year) : null;
  const next = addMonth(mergeArchives(await readLocal(year), remote), year, month, entries);
  await saveMedia(archiveId(year), new Blob([JSON.stringify(next)], { type: TYPE }));
  if (!hasMonth(await readLocal(year), month, entries)) return false;
  if (key && !((await writeRemote(key, next)) && hasMonth(await readRemote(key, year), month, entries))) return false;
  return true;
}

/**
 * With sync on, makes sure every month archived on this device is in the cloud copy too: sync may
 * have been turned on after they were archived. Reads back before trusting it.
 */
async function backfill(key: CryptoKey): Promise<void> {
  const years = [...new Set((S.archived ?? []).map((m) => Number(m.slice(0, 4))))];
  for (const year of years) {
    const local = await readLocal(year);
    if (!local) continue; // archived on another device: the cloud copy is the one it wrote
    const remote = await readRemote(key, year);
    const missing = Object.entries(local.months).filter(([m, entries]) => !hasMonth(remote, m, entries));
    if (!missing.length) continue;
    const next = mergeArchives(local, remote) ?? local;
    if (!(await writeRemote(key, next))) return;
    const back = await readRemote(key, year);
    if (missing.some(([m, entries]) => !hasMonth(back, m, entries))) return;
  }
}

async function pass(): Promise<void> {
  const code = SYNC.code;
  const key = code ? await vaultKey(code) : null;
  if (key) await backfill(key);
  const months = archivableMonths(S, today());
  const done: string[] = [];
  for (const month of months) {
    if (!(await archiveMonth(month, key))) break; // try again on the next pass
    done.push(month);
  }
  if (code !== SYNC.code) return; // sync was turned on or off meanwhile: try again next time
  if (done.length) {
    S.archived = cleanArchived([...(S.archived ?? []), ...done]);
    save();
  }
  await trim(key);
}

/**
 * Takes archived months out of the log. Every copy is checked against the entries as they are now
 * (a check-in may have been edited since it was archived); a copy that's behind is archived again
 * first. Any failure stops here and leaves the log as it is.
 */
async function trim(key: CryptoKey | null): Promise<void> {
  const t = today();
  const cutoff = detailStart(t);
  const months = (S.archived ?? []).filter((m) => m < cutoff && S.log.some((e) => monthOf(e.day) === m));
  const code = SYNC.code;
  let next = S;
  for (const month of months) {
    const year = Number(month.slice(0, 4));
    const entries = monthEntries(S, month);
    const current =
      hasMonth(await readLocal(year), month, entries) &&
      (!key || hasMonth(await readRemote(key, year), month, entries));
    if (!current && !(await archiveMonth(month, key))) break;
    next = compactMonth(next, month, t);
  }
  if (next === S || code !== SYNC.code) return;
  Object.assign(S, { rollups: next.rollups, checkinXp: next.checkinXp, log: next.log });
  save();
  render();
}

let running: Promise<void> | null = null;

/** Archives any months that are due. Passes never overlap; a failed one leaves things as they were. */
export function archiveSoon(): Promise<void> {
  running ??= pass()
    .catch((e: unknown) => {
      console.warn("Couldn't archive yet", e); // offline or a server error: the next pass tries again
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export function initArchive(): void {
  onSynced(() => void archiveSoon());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void archiveSoon();
  });
  void archiveSoon();
}

/**
 * Every archived year's file, for downloads and backups: this device's copy, or with sync the
 * cloud's. `missing` lists years neither could provide.
 */
export async function readArchives(): Promise<{ files: ArchiveFile[]; missing: number[] }> {
  const years = [...new Set((S.archived ?? []).map((m) => Number(m.slice(0, 4))))].sort();
  const code = SYNC.code;
  const key = code ? await vaultKey(code) : null;
  const files: ArchiveFile[] = [];
  const missing: number[] = [];
  for (const year of years) {
    let file = await readLocal(year);
    if (!file && key) file = await readRemote(key, year).catch(() => null);
    if (file) files.push(file);
    else missing.push(year);
  }
  return { files, missing };
}

/** Keeps archives restored from a backup on this device, merged with any already here. */
export async function keepArchives(files: ArchiveFile[]): Promise<void> {
  for (const f of files) {
    const merged = mergeArchives(await readLocal(f.year), f) ?? f;
    await saveMedia(archiveId(f.year), new Blob([JSON.stringify(merged)], { type: TYPE }));
  }
}
