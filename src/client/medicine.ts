/**
 * The medicine log in Settings (design note 0003): the switch, the list of medicines, and the form
 * to add or edit one. Everything lives in S.meds, which sync seals whole.
 */
import {
  MED_REPEATS,
  describeMedicine,
  emptyMeds,
  medCheck,
  saveMedicine,
  setActive,
  withReminders,
  type MedInput,
  type MedKind,
  type MedRepeat,
  type Medicine,
} from "../core/medicine";
import { $, el } from "./dom";
import { render } from "./render";
import { S, save, today } from "./store";
import { onSynced } from "./sync";
import { tell } from "./toast";

const TIME_IDS = ["#medTime1", "#medTime2", "#medTime3", "#medTime4"];
/** The medicine being edited, or null when adding one. */
let editing: number | null = null;

const input = (id: string) => $<HTMLInputElement>(id);

/** A random id for a private reminder: nothing in it links back to the medicine. */
const reminderId = () => crypto.getRandomValues(new Uint32Array(2)).reduce((s, n) => s + n.toString(16), "r");

/**
 * Every change to the medicine list goes through here, so the nameless reminders the server can
 * see (S.privateReminders) always match it: one per scheduled time with reminders on.
 */
function commit(meds: typeof S.meds): void {
  const r = withReminders(meds, reminderId);
  if (r.meds) S.meds = r.meds;
  else delete S.meds;
  S.privateReminders = r.privateReminders;
  save();
  showMeds();
}
const kindNow = (): MedKind =>
  document.querySelector<HTMLInputElement>('input[name="medKind"]:checked')?.value === "scheduled" ?
    "scheduled"
  : "asNeeded";

function showSchedule(): void {
  $("#medSchedule").hidden = kindNow() !== "scheduled";
}

function formValue(): MedInput {
  const repeat = $<HTMLSelectElement>("#medRepeat").value as MedRepeat;
  return {
    name: input("#medName").value,
    dose: input("#medDose").value,
    kind: kindNow(),
    times: TIME_IDS.map((id) => input(id).value).filter(Boolean),
    repeat: MED_REPEATS.includes(repeat) ? repeat : "daily",
    note: input("#medNote").value,
    remind: input("#medRemind").checked,
  };
}

function openForm(med?: Medicine): void {
  editing = med?.id ?? null;
  $("#medTitle").textContent = med ? `Edit ${med.name}` : "Add medicine";
  input("#medName").value = med?.name ?? "";
  input("#medDose").value = med?.dose ?? "";
  input("#medNote").value = med?.note ?? "";
  const kind = med?.kind ?? "asNeeded";
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="medKind"]')) r.checked = r.value === kind;
  TIME_IDS.forEach((id, i) => {
    input(id).value = med?.times?.[i] ?? "";
  });
  $<HTMLSelectElement>("#medRepeat").value = med?.repeat ?? "daily";
  input("#medRemind").checked = med ? med.remind === true : true;
  $("#medError").textContent = "";
  showSchedule();
  $<HTMLDialogElement>("#medDialog").showModal();
  input("#medName").focus();
}

function saveForm(): void {
  const value = formValue();
  const problem = medCheck(value);
  if (problem) {
    $("#medError").textContent = problem;
    return;
  }
  $<HTMLDialogElement>("#medDialog").close();
  commit(saveMedicine(S.meds, value, today(), editing ?? undefined));
}

function item(med: Medicine): HTMLLIElement {
  const li = el("li");
  const text = el("span", med.active ? "" : "med-stopped");
  const name = el("b", "", med.name);
  text.append(name, ` · ${describeMedicine(med)}${med.active ? "" : " · stopped"}`);
  const edit = el("button", "btn small ghost", "Edit");
  const toggle = el("button", "btn small ghost", med.active ? "Stop" : "Start again");
  edit.type = toggle.type = "button";
  edit.setAttribute("aria-label", `Edit ${med.name}`);
  toggle.setAttribute("aria-label", med.active ? `Stop ${med.name}` : `Start ${med.name} again`);
  edit.onclick = () => {
    openForm(med);
  };
  toggle.onclick = () => {
    if (!S.meds) return;
    commit(setActive(S.meds, med.id, !med.active));
  };
  li.append(text, edit, toggle);
  return li;
}

/** Draws the Medicine section of Settings. */
export function showMeds(): void {
  render(); // the 💊 Medicine button and the due card follow the list
  const on = S.meds?.on === true;
  input("#medOn").checked = on;
  $("#medItems").hidden = !on;
  const list = S.meds?.list ?? [];
  $("#medEmpty").hidden = list.length > 0;
  $("#medList").replaceChildren(...list.map(item));
  // The backup holds the medicine log whether it's on or off; the spreadsheet only while it's on.
  $("#backupMedHint").hidden = !list.length && !S.meds?.doses.length;
  $("#historyMedHint").hidden = !on;
}

export function initMedicine(): void {
  onSynced(showMeds); // a linked device's log can arrive while Settings is open
  input("#medOn").onchange = () => {
    if (!input("#medOn").checked) {
      commit({ ...(S.meds ?? emptyMeds()), on: false });
      return;
    }
    // Turning it on asks first (consent, note 0004). It stays off unless "Turn on" is chosen.
    input("#medOn").checked = false;
    const ask = $<HTMLDialogElement>("#medConsent");
    ask.returnValue = "";
    ask.showModal();
  };
  $<HTMLDialogElement>("#medConsent").addEventListener("close", () => {
    if ($<HTMLDialogElement>("#medConsent").returnValue === "on") commit({ ...(S.meds ?? emptyMeds()), on: true });
    input("#medOn").focus();
  });
  $("#medAdd").onclick = () => {
    openForm();
  };
  $("#medSave").onclick = saveForm;
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="medKind"]')) r.onchange = showSchedule;
  $("#medDelete").onclick = () => {
    if (
      !confirm(
        "Delete your medicine list and log? With sync on, they're removed from the cloud at the next sync. This can't be undone.",
      )
    )
      return;
    commit(undefined);
    tell("#medMsg", "Medicine data deleted.");
  };
}
