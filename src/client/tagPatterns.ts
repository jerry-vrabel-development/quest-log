/** Journey's "Tags and mood" (#19 part 2): which tags come up on harder and better check-ins. */
import { BETTER_AT, HARDER_AT, PATTERN_MIN, tagList, tagPatterns } from "../core/tags";
import { el } from "./dom";
import { S } from "./store";

const times = (n: number) => (n === 1 ? "once" : `${String(n)} times`);

function side(title: string, tags: [string, number][]): HTMLElement {
  const wrap = el("div", "tag-side");
  wrap.append(el("h3", "", title));
  if (!tags.length) {
    wrap.append(el("p", "empty", `No tag has come up ${String(PATTERN_MIN)} times here yet.`));
    return wrap;
  }
  const ul = el("ul", "tag-counts");
  for (const [tag, n] of tags) {
    const li = el("li");
    li.append(el("span", "tag-name", tag), el("span", "tag-n", times(n)));
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

/** Shown once someone has used a tag; before that there's nothing to say. */
export function tagPatternsSection(box: HTMLElement): void {
  if (!tagList(S).length) return;
  const heading = el("h2", "", "Tags and mood");
  heading.id = "tagPatternsHeading";
  const section = el("section", "tag-patterns");
  section.setAttribute("aria-labelledby", heading.id);
  section.append(heading);
  const { harder, better } = tagPatterns(S);
  if (!harder.length && !better.length) {
    section.append(
      el(
        "p",
        "empty",
        `Once a tag comes up ${String(PATTERN_MIN)} times on check-ins at ${String(HARDER_AT)} or below, ` +
          `or at ${String(BETTER_AT)} or above, it shows here.`,
      ),
    );
  } else {
    section.append(
      el(
        "p",
        "insight",
        `Tags that came up at least ${String(PATTERN_MIN)} times. They show what went together, not what caused what.`,
      ),
      side(`When you checked in at ${String(HARDER_AT)} or below`, harder),
      side(`When you checked in at ${String(BETTER_AT)} or above`, better),
    );
  }
  box.append(section);
}
