/**
 * Tag buttons for a check-in (#19), used by the Log and the mood editor: your own tags, most used
 * first, or a few starters until you have some. Picked shows as ✓ and aria-pressed, never color alone.
 */
import { STARTER_TAGS, TAG_MAX, cleanTags, tagList } from "../core/tags";
import { el } from "./dom";
import { S } from "./store";

export interface TagPicker {
  /** Shows the picker for a check-in with these tags. */
  reset(tags?: string[]): void;
  picked(): string[];
}

let made = 0;

export function tagPicker(box: HTMLElement): TagPicker {
  const id = `tags${String(++made)}`;
  let chosen: string[] = [];
  let shown: string[] = [];

  const group = el("fieldset", "tag-picker");
  const legend = el("legend", "", "Tags ");
  legend.append(el("span", "hint", "(optional)"));
  group.append(legend);
  const buttons = el("div", "tag-row");
  const input = el("input");
  input.id = id;
  input.maxLength = TAG_MAX;
  input.placeholder = "e.g. went for a walk";
  const label = el("label", "visually-hidden", "Add a tag");
  label.htmlFor = id;
  const add = el("button", "btn small ghost", "Add");
  add.type = "button";
  const addRow = el("div", "tag-add");
  addRow.append(label, input, add);
  group.append(buttons, addRow);
  box.replaceChildren(group);

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const isPicked = (t: string) => chosen.some((c) => same(c, t));

  const paint = () => {
    buttons.replaceChildren(
      ...shown.map((t) => {
        const on = isPicked(t);
        const b = el("button", "tag" + (on ? " on" : ""), (on ? "✓ " : "") + t);
        b.type = "button";
        b.setAttribute("aria-pressed", String(on));
        b.setAttribute("aria-label", t);
        b.onclick = () => {
          chosen = on ? chosen.filter((c) => !same(c, t)) : cleanTags([...chosen, t]);
          paint();
          buttons.querySelector<HTMLButtonElement>(`[aria-label="${CSS.escape(t)}"]`)?.focus();
        };
        return b;
      }),
    );
  };

  const addTyped = () => {
    const [t] = cleanTags([input.value]);
    if (!t) return;
    const known = shown.find((s) => same(s, t));
    if (!known) shown = [...shown, t];
    chosen = cleanTags([...chosen, known ?? t]);
    input.value = "";
    paint();
  };
  add.onclick = addTyped;
  // Enter adds the tag; it never saves the whole check-in by accident.
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    addTyped();
  });

  return {
    reset(tags = []) {
      chosen = cleanTags(tags);
      const mine = tagList(S).map(([t]) => t);
      shown = cleanTags([...(mine.length ? mine : STARTER_TAGS), ...chosen]);
      input.value = "";
      paint();
    },
    picked: () => [...chosen],
  };
}
