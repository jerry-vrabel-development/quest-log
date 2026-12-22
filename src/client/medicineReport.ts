/**
 * Report for my doctor (design note 0003, part 5). Built on the device from what was logged:
 * 30 or 90 days, chosen medicines, mood only if asked. Print (or save as PDF through the
 * browser's print) or copy. Nothing here sends anything anywhere.
 */
import { medReport } from "../core/medicine";
import { $, el } from "./dom";
import { S, today } from "./store";

const pad = (n: number) => String(n).padStart(2, "0");
const clockOf = (at: number) => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const form = () => $<HTMLFormElement>("#medReportForm");
const text = () => $<HTMLTextAreaElement>("#medReportText");

function compose(): string {
  const days = Number(new FormData(form()).get("medReportDays") ?? 30);
  const medIds = [...document.querySelectorAll<HTMLInputElement>("#medReportMeds input:checked")].map((i) =>
    Number(i.value),
  );
  const report = medReport(S.meds, S.moods, {
    today: today(),
    now: clockOf(Date.now()),
    days,
    mood: $<HTMLInputElement>("#medReportMood").checked,
    name: S.profile?.name ?? "",
    medIds,
    clockOf,
  });
  text().value = report;
  return report;
}

export function openMedReport(): void {
  form().reset();
  const box = $("#medReportMeds");
  box.replaceChildren(el("legend", "", "Medicines"));
  for (const med of S.meds?.list ?? []) {
    const input = el("input");
    input.type = "checkbox";
    input.value = String(med.id);
    input.checked = med.active;
    const label = el("label");
    label.append(input, ` ${med.name}${med.active ? "" : " (stopped)"}`);
    box.append(label);
  }
  $("#medReportStatus").textContent = "";
  compose();
  $<HTMLDialogElement>("#medReportDialog").showModal();
}

async function copy(): Promise<void> {
  const status = $("#medReportStatus");
  try {
    await navigator.clipboard.writeText(compose());
    status.textContent = "Copied. Paste it wherever you like.";
  } catch {
    text().select();
    status.textContent = "Couldn't copy automatically: the text is selected, so copy it from there.";
  }
}

function print(): void {
  const area = $("#printArea");
  area.textContent = compose();
  document.body.classList.add("print-report");
  // afterprint fires once the print (or Save as PDF) window closes, so the page is back to normal.
  window.addEventListener(
    "afterprint",
    () => {
      document.body.classList.remove("print-report");
      area.textContent = "";
    },
    { once: true },
  );
  window.print();
}

export function initMedReport(): void {
  form().addEventListener("change", () => {
    compose();
    $("#medReportStatus").textContent = "";
  });
  $("#medReportCopy").addEventListener("click", () => void copy());
  $("#medReportPrint").addEventListener("click", print);
}
