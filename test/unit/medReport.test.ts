import { describe, expect, it } from "vitest";
import { logDose, medReport, saveMedicine, type MedLog } from "../../src/core/medicine";
import type { Mood } from "../../src/core/types";

const today = "2026-12-21"; // Monday
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00Z`);
const clockOf = (t: number) => new Date(t).toISOString().slice(11, 16); // UTC, so the test is the same everywhere

function meds(): MedLog {
  let m = saveMedicine(
    undefined,
    { name: "Lisinopril", dose: "10 mg", kind: "scheduled", times: ["08:00"], repeat: "daily", note: "" },
    "2026-12-18",
  );
  m = saveMedicine(
    m,
    { name: "Aspirin", dose: "2 tablets", kind: "asNeeded", times: [], repeat: "daily", note: "" },
    "2026-12-01",
  );
  const log = (medId: number, day: string, slot: string | undefined, status: "taken" | "skipped", hhmm = "08:05") =>
    (m = logDose(m, { medId, day, slot, status, at: at(day, hhmm) }).meds);
  log(1, "2026-12-18", "08:00", "taken");
  log(1, "2026-12-19", "08:00", "skipped");
  log(1, "2026-12-21", "08:00", "taken");
  log(2, "2026-12-10", undefined, "taken", "09:00");
  log(2, "2026-12-10", undefined, "taken", "14:00");
  log(2, "2026-12-15", undefined, "taken", "12:00");
  return m;
}

const moods: Mood[] = [
  { at: at("2026-12-20", "10:00"), day: "2026-12-20", v: 6, s: 10 },
  { at: at("2026-12-21", "07:00"), day: "2026-12-21", v: 4, s: 10 },
  { at: at("2026-12-21", "18:00"), day: "2026-12-21", v: 7, s: 10, note: "private words" },
];

const base = { today, now: "09:00", days: 30, mood: false, name: "Jerry", clockOf };

describe("medReport: a self-reported log to show a doctor", () => {
  it("says the period, who logged it, and each medicine with what was taken, skipped and not logged", () => {
    expect(medReport(meds(), moods, base)).toBe(
      [
        "Medicine log · Nov 22 – Dec 21, 2026 (last 30 days)",
        "Logged by Jerry in Quest Log. Self-reported, not verified.",
        "",
        "Lisinopril · 10 mg · 8:00 AM, every day",
        "Taken 2 of 4 scheduled times · 1 skipped · 1 not logged",
        "Skipped: Dec 19, 8:00 AM",
        "Not logged: Dec 20, 8:00 AM",
        "",
        "Aspirin · 2 tablets · as needed",
        "Taken 3 times on 2 days",
        "Dec 10, 9:00 AM · Dec 10, 2:00 PM · Dec 15, 12:00 PM",
      ].join("\n"),
    );
  });

  it("adds mood check-ins only when asked, numbers only, never their notes", () => {
    const text = medReport(meds(), moods, { ...base, mood: true });
    expect(text.endsWith(["", "Mood check-ins (1–10)", "Dec 20: 6 · Dec 21: 4, 7"].join("\n"))).toBe(true);
    expect(text).not.toContain("private words");
    expect(medReport(meds(), moods, base)).not.toContain("Mood");
  });

  it("covers 90 days when asked, and only the medicines chosen", () => {
    const text = medReport(meds(), moods, { ...base, days: 90, medIds: [2] });
    expect(text.split("\n")[0]).toBe("Medicine log · Sep 23 – Dec 21, 2026 (last 90 days)");
    expect(text).not.toContain("Lisinopril");
    expect(text).toContain("Aspirin");
  });

  it("works without a name, and says so when nothing is chosen", () => {
    const text = medReport(meds(), [], { ...base, name: "", medIds: [] });
    expect(text.split("\n")[1]).toBe("Logged in Quest Log. Self-reported, not verified.");
    expect(text).toContain("No medicines chosen.");
  });

  it("keeps a long list readable: the first 20, then how many more", () => {
    let m = meds();
    for (let i = 0; i < 25; i++)
      m = logDose(m, { medId: 2, status: "taken", day: "2026-12-16", at: at("2026-12-16", "10:00") + i * 60_000 }).meds;
    const line =
      medReport(m, [], { ...base, medIds: [2] })
        .split("\n")
        .at(-1) ?? "";
    expect(line.split(" · ")).toHaveLength(21);
    expect(line.endsWith("and 8 more")).toBe(true);
  });
});
