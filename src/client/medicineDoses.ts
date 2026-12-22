/**
 * Logging doses (design note 0003, part 2): the card on the main screen when a scheduled dose's
 * time has come, and the 💊 Medicine dialog. A prescribed dose taken earns MED_XP once per
 * scheduled time; as-needed doses and skips earn nothing, and a missed dose is never held against you.
 */
import {
  ago,
  clock12,
  describeMedicine,
  dueNow,
  lastTaken,
  logDose,
  undoDose,
  type Dose,
  type DoseInput,
  type MedLog,
  type Medicine,
} from "../core/medicine";
import { $, el } from "./dom";
import { render } from "./render";
import { S, save, today } from "./store";
import { onSynced } from "./sync";
import { toast } from "./toast";

/** "HH:MM" now, on this device's clock. */
function timeNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "9:00 AM" for a moment, on this device's clock. */
function clockAt(at: number): string {
  const d = new Date(at);
  return clock12(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
}

function button(text: string, label: string, ghost: boolean, onClick: () => void): HTMLButtonElement {
  const b = el("button", ghost ? "btn small ghost" : "btn small", text);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.onclick = onClick;
  return b;
}

/** Applies a change to the log, with its XP, then redraws everything that shows it. */
function apply(change: (m: MedLog) => { meds: MedLog; xp: number }): number {
  if (!S.meds) return 0;
  const { meds, xp } = change(S.meds);
  S.meds = meds;
  S.xp = Math.max(0, S.xp + xp);
  save();
  render(); // the HUD and the due card
  if ($<HTMLDialogElement>("#medLogDialog").open) drawDialog();
  return xp;
}

function log(med: Medicine, status: Dose["status"], slot?: string): void {
  const input: DoseInput = { medId: med.id, status, at: Date.now(), day: today() };
  if (slot) input.slot = slot;
  const xp = apply((m) => logDose(m, input));
  if (status === "taken")
    toast("medicine", `${med.name} taken`, xp > 0 ? `+${String(xp)} XP` : `at ${clockAt(input.at)}`);
}

const slotName = (med: Medicine, slot: string) => `${med.name}, ${clock12(slot)}`;

/** The card on the main screen: scheduled doses whose time has come today, with nothing logged. */
export function showMedDue(): void {
  const due = dueNow(S.meds, today(), timeNow());
  $("#medBtn").hidden = S.meds?.on !== true;
  $("#medDue").hidden = due.length === 0;
  $("#medDueList").replaceChildren(
    ...due.map(({ med, slot }) => {
      const li = el("li");
      const text = el("span");
      text.append("💊 ", el("b", "", med.name), ` · ${med.dose ? `${med.dose} · ` : ""}${clock12(slot)}`);
      const btns = el("span", "banner-btns");
      btns.append(
        button("Skip", `Skip: ${slotName(med, slot)}`, true, () => {
          log(med, "skipped", slot);
        }),
        button("Taken", `Taken: ${slotName(med, slot)}`, false, () => {
          log(med, "taken", slot);
        }),
      );
      li.append(text, btns);
      return li;
    }),
  );
}

function scheduledItem(med: Medicine, day: string, now: string): HTMLElement[] {
  const ul = el("ul", "med-slots");
  for (const slot of med.times ?? []) {
    const dose = S.meds?.doses.find((d) => d.medId === med.id && d.day === day && d.slot === slot);
    const li = el("li");
    const state =
      dose?.status === "taken" ? `Taken at ${clockAt(dose.at)}`
      : dose?.status === "skipped" ? "Skipped"
      : slot <= now ? "Due"
      : "Later today";
    li.append(el("span", "", `${clock12(slot)}: ${state}`));
    const btns = el("span", "banner-btns");
    if (dose?.status !== "taken")
      btns.append(
        button("Taken", `Taken: ${slotName(med, slot)}`, false, () => {
          log(med, "taken", slot);
        }),
      );
    if (!dose)
      btns.append(
        button("Skip", `Skip: ${slotName(med, slot)}`, true, () => {
          log(med, "skipped", slot);
        }),
      );
    if (dose)
      btns.append(
        button("Undo", `Undo: ${slotName(med, slot)}`, true, () => {
          apply((m) => undoDose(m, dose.at, med.id));
        }),
      );
    li.append(btns);
    ul.append(li);
  }
  return [ul];
}

function asNeededItem(med: Medicine, day: string): HTMLElement[] {
  const last = lastTaken(S.meds, med.id);
  const todays = (S.meds?.doses ?? [])
    .filter((d) => d.medId === med.id && d.day === day && d.status === "taken")
    .sort((a, b) => a.at - b.at);
  const out: HTMLElement[] = [
    el(
      "p",
      "",
      last ?
        `Last taken: ${last.day === day ? "" : `${last.day}, `}${clockAt(last.at)}, ${ago(Date.now(), last.at)}`
      : "Not logged yet",
    ),
  ];
  if (todays.length) out.push(el("p", "hint", `Today: ${todays.map((d) => clockAt(d.at)).join(", ")}`));
  const btns = el("span", "banner-btns");
  btns.append(
    button("Log a dose", `Log a dose of ${med.name}`, false, () => {
      log(med, "taken");
    }),
  );
  const newest = todays.at(-1);
  if (newest)
    btns.append(
      button("Undo last", `Undo the last dose of ${med.name}`, true, () => {
        apply((m) => undoDose(m, newest.at, med.id));
      }),
    );
  out.push(btns);
  return out;
}

function drawDialog(): void {
  const day = today();
  const now = timeNow();
  const meds = (S.meds?.list ?? []).filter((m) => m.active);
  $("#medLogList").replaceChildren(
    ...(meds.length ?
      meds.map((med) => {
        const box = el("div", "med-item");
        box.append(el("h3", "", med.name), el("p", "hint", describeMedicine(med)));
        box.append(...(med.kind === "scheduled" ? scheduledItem(med, day, now) : asNeededItem(med, day)));
        return box;
      })
    : [el("p", "hint", "No medicines yet. Add them in Settings → Medicine.")]),
  );
}

export function initMedicineDoses(): void {
  $("#medBtn").onclick = () => {
    drawDialog();
    $<HTMLDialogElement>("#medLogDialog").showModal();
  };
  onSynced(showMedDue);
  // A dose's time can come while the app is open.
  setInterval(showMedDue, 60_000);
  showMedDue();
}
