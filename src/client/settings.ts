/** Settings dialog: theme, calendar export, backup / restore, reset. */
import { DEMO, resetDemo } from "./demo";
import { historyCsv, logRoom } from "../core/history";
import { buildIcs } from "../core/ics";
import { removeTag, renameTag, tagList } from "../core/tags";
import type { State } from "../core/types";
import { $, download, el, fmtClock } from "./dom";
import { updateNotifUI } from "./reminders";
import { render } from "./render";
import { S, reset, save, setState, today } from "./store";
import { setSplashOn, splashOn } from "./session";
import { setSoundOn, soundOn } from "./sound";
import { ROOM_WARN_PERCENT } from "../core/room";
import { SYNC, pushState } from "./sync";
import { clearTold, tell } from "./toast";

const THEMES: readonly State["theme"][] = ["", "light", "dark"];

export function applyTheme(): void {
  const root = document.documentElement;
  if (S.theme) root.dataset.theme = S.theme;
  else delete root.dataset.theme;
  $<HTMLSelectElement>("#themeSel").value = S.theme;
}

async function restore(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const data: unknown = JSON.parse(await file.text());
    if (!data || typeof data !== "object" || !Array.isArray((data as { quests?: unknown }).quests)) {
      throw new Error("not a Quest Log backup");
    }
    if (!confirm("Replace your current quests, XP and loot with this backup?")) return;
    setState(data);
    save();
    void pushState(true);
    applyTheme();
    render();
    tell("#restoreMsg", `Backup loaded. ${S.quests.length} quests, ${S.xp} XP.`);
  } catch {
    alert("That file couldn't be read as a Quest Log backup.");
  } finally {
    input.value = "";
  }
}

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

/** Your tags (#19), each with how many check-ins have it, and buttons to rename or remove it. */
function showTags(): void {
  const list = $("#tagsList");
  const tags = tagList(S);
  if (!tags.length) {
    list.replaceChildren(el("li", "hint", "No tags yet. Add some when you log how you are."));
    return;
  }
  list.replaceChildren(
    ...tags.map(([tag, n]) => {
      const li = el("li");
      const rename = el("button", "btn small ghost", "Rename");
      const remove = el("button", "btn small ghost danger", "Remove");
      rename.type = remove.type = "button";
      rename.setAttribute("aria-label", `Rename ${tag}`);
      remove.setAttribute("aria-label", `Remove ${tag}`);
      rename.onclick = () => {
        const to = prompt(`Rename "${tag}" to:`, tag);
        if (to === null) return;
        const changed = renameTag(S, tag, to);
        if (!changed) return;
        save();
        render();
        showTags();
        tell("#tagsMsg", `Renamed on ${plural(changed, "check-in")}.`);
      };
      remove.onclick = () => {
        if (!confirm(`Remove "${tag}" from ${plural(n, "check-in")}? The check-ins stay.`)) return;
        const changed = removeTag(S, tag);
        save();
        render();
        showTags();
        tell("#tagsMsg", `Removed from ${plural(changed, "check-in")}.`);
      };
      const name = el("span", "", `${tag} `);
      name.append(el("span", "count", `· ${String(n)}`));
      li.append(name, rename, remove);
      return li;
    }),
  );
}

/** What's kept in detail, where older months went, and (near the cap) what happens when it fills. */
function showHistoryRoom(): void {
  const { used, max, percent } = logRoom(S);
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [`Full detail: the last 12 months, ${n(used)} ${used === 1 ? "entry" : "entries"}.`];
  if (S.archived?.length)
    parts.push(
      SYNC.code ?
        "Older months are in your yearly archive, on this device and encrypted in the cloud."
      : "Older months are in your yearly archive on this device only. Download your history to keep a copy elsewhere.",
    );
  if (percent >= ROOM_WARN_PERCENT)
    parts.push(`When the log reaches ${n(max)} entries, the oldest drop off. Download your history to keep them.`);
  $("#historyRoom").textContent = parts.join(" ");
}

export function initSettings(): void {
  $("#settingsBtn").onclick = () => {
    updateNotifUI();
    showTags();
    showHistoryRoom();
    $<HTMLDialogElement>("#settings").showModal();
  };
  $("#settings").addEventListener("close", clearTold); // don't show an old message next time
  const soundSel = $<HTMLSelectElement>("#soundSel");
  soundSel.value = soundOn() ? "1" : "0";
  soundSel.onchange = () => {
    setSoundOn(soundSel.value === "1");
  };
  const splashSel = $<HTMLSelectElement>("#splashSel");
  splashSel.value = splashOn() ? "1" : "0";
  splashSel.onchange = () => {
    setSplashOn(splashSel.value === "1");
  };
  $("#themeSel").onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value as State["theme"];
    S.theme = THEMES.includes(v) ? v : "";
    save();
    applyTheme();
  };
  $("#icsAll").onclick = () => {
    const qs = S.quests.filter((q) => q.due && !q.done);
    if (!qs.length) {
      tell("#icsMsg", "Nothing scheduled. Give a quest a date first.");
      return;
    }
    download(buildIcs(qs), "quest-log.ics", "text/calendar");
  };
  $("#exportBtn").onclick = () =>
    download(JSON.stringify(S, null, 2), `quest-log-backup-${today()}.json`, "application/json");
  $("#historyBtn").onclick = () =>
    download(historyCsv(S, fmtClock), `quest-log-history-${today()}.csv`, "text/csv;charset=utf-8");
  $("#importBtn").onclick = () => {
    $<HTMLInputElement>("#importFile").click();
  };
  $("#importFile").onchange = restore;
  if (DEMO) {
    $("#demoRow").hidden = false;
    $<HTMLAnchorElement>("#leaveDemo").href = location.pathname;
  }
  $("#resetBtn").onclick = () => {
    if (DEMO) {
      void resetDemo();
      return;
    }
    if (!confirm("Reset all quests, XP and loot? Consider exporting a backup first.")) return;
    reset();
    save();
    applyTheme();
    render();
    $<HTMLDialogElement>("#settings").close();
  };
}
