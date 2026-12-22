/**
 * Journey's medicine section (design note 0003, part 4): each medicine over the last 30 days in
 * words, and the doses of those days, which can be changed (taken / skipped) or deleted. XP
 * follows exactly: what a dose earned comes back when it's deleted or marked skipped.
 */
import {
  SUMMARY_DAYS,
  clock12,
  logDose,
  medSummary,
  undoDose,
  type Dose,
  type MedLog,
  type Medicine,
} from "../core/medicine";
import { addDays } from "../core/dates";
import { el } from "./dom";
import { openMedReport } from "./medicineReport";
import { S, save, today } from "./store";

const pad = (n: number) => String(n).padStart(2, "0");
const timeOf = (at: number) => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dayLabel = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** "Lisinopril, Dec 19, 8:00 AM": the scheduled time for a scheduled dose, else when it was logged. */
const doseName = (med: Medicine, d: Dose) => `${med.name}, ${dayLabel(d.day)}, ${clock12(d.slot ?? timeOf(d.at))}`;

/** The dose list stays open across redraws (each change redraws Journey). */
let dosesOpen = false;

function button(text: string, label: string, ghost: boolean, onClick: () => void): HTMLButtonElement {
  const b = el("button", ghost ? "btn small ghost" : "btn small", text);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.onclick = onClick;
  return b;
}

export function medJourneySection(box: HTMLElement, rerender: () => void): void {
  const meds = S.meds;
  if (!meds?.on) return;
  const t = today();
  const lines = medSummary(meds, t, timeOf(Date.now()));
  const heading = el("h2", "", `Medicine · last ${String(SUMMARY_DAYS)} days`);
  heading.id = "medJourneyHeading";
  const section = el("section", "med-journey");
  section.id = "medJourney";
  section.setAttribute("aria-labelledby", heading.id);
  section.append(heading, el("p", "hint", "What you logged, nothing more. It isn't medical advice."));
  if (!lines.length) section.append(el("p", "empty", "No medicines yet. Add them in Settings → Medicine."));
  const ul = el("ul", "med-summary");
  for (const { med, text } of lines) {
    const li = el("li");
    li.append(el("b", "", med.name), ` · ${text}`);
    ul.append(li);
  }
  if (lines.length) section.append(ul);
  if (meds.list.length) {
    const report = el("button", "btn small ghost", "📄 Report for my doctor");
    report.type = "button";
    report.id = "medReportBtn";
    report.onclick = openMedReport;
    section.append(report);
  }

  const from = addDays(t, 1 - SUMMARY_DAYS);
  const doses = meds.doses.filter((d) => d.day >= from && d.day <= t);
  if (doses.length) {
    const details = el("details", "med-doses");
    details.open = dosesOpen;
    details.ontoggle = () => {
      dosesOpen = details.open;
    };
    details.append(el("summary", "", `Doses in the last ${String(SUMMARY_DAYS)} days (${String(doses.length)})`));
    const list = el("ul", "med-slots");
    const apply = (change: (m: MedLog) => { meds: MedLog; xp: number }) => {
      if (!S.meds) return;
      const r = change(S.meds);
      S.meds = r.meds;
      S.xp = Math.max(0, S.xp + r.xp);
      save();
      rerender();
    };
    for (const d of doses) {
      const med = meds.list.find((m) => m.id === d.medId);
      if (!med) continue;
      const li = el("li");
      const state = d.status === "taken" ? `Taken at ${clock12(timeOf(d.at))}` : "Skipped";
      li.append(el("span", "", `${dayLabel(d.day)} · ${med.name}${d.slot ? ` (${clock12(d.slot)})` : ""} · ${state}`));
      const btns = el("span", "banner-btns");
      const name = doseName(med, d);
      if (d.slot) {
        const next: Dose["status"] = d.status === "taken" ? "skipped" : "taken";
        btns.append(
          button(
            next === "taken" ? "Mark taken" : "Mark skipped",
            `${next === "taken" ? "Mark taken" : "Mark skipped"}: ${name}`,
            true,
            () => {
              apply((m) => logDose(m, { medId: med.id, slot: d.slot, status: next, at: d.at, day: d.day }));
            },
          ),
        );
      }
      btns.append(
        button("Delete", `Delete: ${name}`, true, () => {
          if (confirm(`Delete this dose (${name})?`)) apply((m) => undoDose(m, d.at, med.id));
        }),
      );
      li.append(btns);
      list.append(li);
    }
    details.append(list);
    section.append(details);
  }
  box.append(section);
}
