/** Journey's summary: a day, week, month or year, with arrows back through the record, or all time (#36). */
import { moodLabel } from "../core/rules";
import {
  hasEarlier,
  SUMMARY_PERIODS,
  summaryFor,
  type PeriodSummary,
  type Summary,
  type SummaryPeriod,
} from "../core/summary";
import { el, fmtDay, fmtFullDate, fmtMonth, fmtMonthDay } from "./dom";
import { S } from "./store";

const PERIOD_NAME: Record<SummaryPeriod, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  year: "Year",
  all: "All time",
};
/** What to call the current period and the one before it. */
const NEAR: Record<SummaryPeriod, readonly [string, string?]> = {
  day: ["Today", "Yesterday"],
  week: ["This week", "Last week"],
  month: ["This month"],
  year: ["This year"],
  all: ["All time"],
};

// Kept between redraws (a sync, a tab change), and back to this week on the next open.
let period: SummaryPeriod = "week";
let back = 0;

/** A year has more areas and notes than fit on a phone: the top areas and the latest notes are shown. */
const AREAS_SHOWN = 6;
const NOTES_SHOWN = 10;

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"}`;
const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

/** "This week · Dec 14 – Dec 20". The dates stay together if the line wraps. */
function rangeTitle({ range: { start, end }, since }: PeriodSummary): (Node | string)[] {
  const dates =
    period === "all" ? `since ${fmtFullDate(start)}`
    : period === "year" ? start.slice(0, 4) + (since ? `, since ${fmtMonthDay(since)}` : "")
    : period === "day" ? fmtDay(start)
    : period === "week" ? `${fmtMonthDay(start)} – ${fmtMonthDay(end)}`
    : fmtMonth(start);
  const near = NEAR[period][back];
  return [near ? `${near} · ` : "", el("span", "dates", dates)];
}

function moodLine({ low, high, average, checks, rose }: NonNullable<Summary["mood"]>): string {
  if (checks === 1) return `${String(low)} out of 10 · ${moodLabel(low)}`;
  const range = low === high ? `${String(low)} out of 10` : `${String(low)} to ${String(high)} out of 10`;
  const parts = [`${range}, average ${oneDecimal(average)}, from ${plural(checks, "check-in")}`];
  if (rose)
    parts.push(period === "day" ? "It rose through the day" : `On ${plural(rose, "day")}, it rose through the day`);
  return parts.join(". ");
}

/** Only what there is: a quiet week has fewer lines, not a column of zeros. */
function rows(s: Summary, t: string): [label: string, ...lines: string[]][] {
  const out: [string, ...string[]][] = [];
  const done = [s.quests && plural(s.quests, "quest"), s.xp && `${String(s.xp)} XP`].filter(Boolean).join(" · ");
  if (done) out.push(["Done", done]);
  if (s.areas.length) {
    const named = s.areas.slice(0, AREAS_SHOWN).map(([area, n]) => `${area} ${String(n)}`);
    const more = s.areas.length - named.length;
    out.push(["Areas", [...named, ...(more ? [`and ${plural(more, "more area")}`] : [])].join(", ")]);
  }
  // A weekday says more than a year does, until the day is in another year.
  const day = (d: string) => (d.slice(0, 4) === t.slice(0, 4) ? fmtDay(d) : fmtFullDate(d));
  if (s.busiest) out.push(["Most active", `${day(s.busiest.day)} · ${plural(s.busiest.quests, "quest")}`]);
  if (s.comebacks)
    out.push(["Comebacks", s.comebacks === 1 ? "You came back once" : `You came back ${plural(s.comebacks, "time")}`]);
  if (s.loot) out.push(["Loot", `${plural(s.loot, "item")} found`]);
  if (s.badges.length) out.push(["Badges", s.badges.join(", ")]);
  if (s.mood) out.push(["Mood", moodLine(s.mood)]);
  if (s.notes.length) {
    const earlier = s.notes.length - NOTES_SHOWN;
    const more = earlier > 0 ? [`and ${plural(earlier, "earlier note")}`] : [];
    out.push([s.notes.length === 1 ? "Your note" : "Your notes", ...s.notes.slice(-NOTES_SHOWN), ...more]);
  }
  return out;
}

function arrow(label: string, icon: string, step: () => void): HTMLButtonElement {
  const b = el("button", "icon-btn", icon);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.onclick = () => {
    if (b.getAttribute("aria-disabled") !== "true") step();
  };
  return b;
}

export function summarySection(box: HTMLElement, t: string): void {
  const heading = el("h2", "", "Summary");
  heading.id = "summaryHeading";
  const card = el("section", "summary");
  card.setAttribute("aria-labelledby", heading.id);

  const choice = el("fieldset", "share-choice");
  choice.append(el("legend", "", "Period"));
  for (const p of SUMMARY_PERIODS) {
    const input = el("input");
    input.type = "radio";
    input.name = "summaryPeriod";
    input.checked = p === period;
    input.onchange = () => {
      period = p;
      back = 0;
      update();
    };
    const label = el("label");
    label.append(input, ` ${PERIOD_NAME[p]}`);
    choice.append(label);
  }

  // Updated in place, so the arrow you pressed keeps the focus and a screen reader hears the new dates.
  const title = el("p", "summary-title");
  title.setAttribute("role", "status");
  const body = el("div");
  const go = (by: number) => () => {
    back += by;
    update();
  };
  const earlier = arrow("Earlier", "‹", go(1));
  const later = arrow("Later", "›", go(-1));
  const nav = el("div", "summary-nav");
  nav.append(earlier, title, later);

  const update = () => {
    const sum = summaryFor(S, { period, today: t, back });
    const { range, summary: s } = sum;
    title.replaceChildren(...rangeTitle(sum));
    earlier.hidden = later.hidden = period === "all";
    earlier.setAttribute("aria-disabled", String(!hasEarlier(S, range.start)));
    later.setAttribute("aria-disabled", String(back === 0));
    if (s.empty) {
      body.replaceChildren(
        el(
          "p",
          "summary-empty",
          back ? "Nothing in the record for this time." : "Nothing here yet. One tiny step is enough.",
        ),
      );
      return;
    }
    const list = el("dl");
    for (const [label, ...lines] of rows(s, t)) list.append(el("dt", "", label), ...lines.map((x) => el("dd", "", x)));
    body.replaceChildren(list);
  };
  update();
  card.append(heading, choice, nav, body);
  box.append(card);
}
