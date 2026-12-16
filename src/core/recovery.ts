/**
 * The recovery file: your sync code in a plain text file, so losing a device doesn't mean losing your data.
 * Made on the device and never sent anywhere. Plain ASCII, so it opens and prints the same everywhere.
 */
export const RECOVERY_FILE = "quest-log-sync-code.txt";

export function recoveryText(code: string, address: string, date: string): string {
  return [
    "QUEST LOG SYNC CODE",
    "",
    "KEEP THIS PRIVATE. Anyone with this code can open your Quest Log data.",
    "",
    "Your sync code:",
    "",
    code,
    "",
    "To get your data back on a new device:",
    `1. Open ${address}`,
    "2. Go to Settings and choose Link with a code.",
    "3. Paste the code.",
    "",
    "If you lose this code and all your devices, nobody can open your check-ins,",
    "notes and photos, including the people who make Quest Log.",
    "",
    "If you delete your data from the server, this code stops working.",
    "",
    `Saved on ${date}.`,
    "",
  ].join("\r\n");
}
