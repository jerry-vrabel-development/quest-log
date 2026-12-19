/**
 * The backup reminder (src/core/backupNudge.ts): without sync, about once a month, a note on the
 * main screen offers to save a backup file. "Not now" puts it away for a week.
 */
import { backupDue, backupLine, firstDay, snoozeUntil } from "../core/backupNudge";
import { DEMO } from "./demo";
import { $ } from "./dom";
import { whenBegun } from "./session";
import { LAST_BACKUP_KEY, exportBackup } from "./settings";
import { S, prefs, today } from "./store";
import { SYNC, onSynced } from "./sync";

const SNOOZE_KEY = "backup-snoozed";

function refresh(): void {
  const last = prefs.get(LAST_BACKUP_KEY);
  const due =
    !DEMO &&
    backupDue({
      today: today(),
      syncOn: !!SYNC.code,
      lastBackup: last,
      snoozedUntil: prefs.get(SNOOZE_KEY),
      firstDay: firstDay(S),
    });
  if (due) $("#backupText").textContent = backupLine(today(), last);
  $("#backupBanner").hidden = !due;
}

export function initBackupNudge(): void {
  $("#backupNow").onclick = () => void exportBackup();
  $("#backupLater").onclick = () => {
    prefs.set(SNOOZE_KEY, snoozeUntil(today()));
    refresh();
  };
  document.addEventListener("backup-saved", refresh);
  onSynced(refresh);
  whenBegun(refresh);
}
