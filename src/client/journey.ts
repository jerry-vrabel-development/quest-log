/** The Journey tab: stat tiles, 14-day charts, tags and mood, badges, best days, categories and the activity log. */
import { describeExtras } from "../core/checkin";
import { addDays } from "../core/dates";
import { moodLabel } from "../core/rules";
import { BADGES, computeStats, moodDays, type MoodDay, type MoodDirection, type Stats } from "../core/stats";
import type { LogEvent, Mood } from "../core/types";
import { addNote, deleteNote, NOTE_MAX } from "../core/memories";
import { el, fmtClock, fmtDay, fmtWeekdayNarrow } from "./dom";
import { hasLocalMedia, showPhoto } from "./media";
import { openMoodEditor } from "./moodEdit";
import { openShare } from "./share";
import { momentsSection } from "./moments";
import { render } from "./render";
import { S, save, when } from "./store";
import { recapCard } from "./recap";
import { summarySection } from "./summary";
import { medJourneySection } from "./medicineJourney";
import { tagPatternsSection } from "./tagPatterns";

const CHART_DAYS = 14;

/** A focusable chart column with a tooltip. `spoken` is for screen readers, when it should differ. */
function chartCol(tip: string, d: string, t: string, spoken = tip) {
  const col = el("div", "col");
  col.tabIndex = 0;
  col.setAttribute("role", "img");
  col.setAttribute("aria-label", spoken);
  col.dataset.tip = tip;
  return { col, label: el("span", "x" + (d === t ? " now" : ""), fmtWeekdayNarrow(d)) };
}

function tiles(box: HTMLElement, st: Stats): void {
  const wrap = el("div", "tiles");
  const items: [string, string | number][] = [
    ["Quests done", st.quests],
    ["Best streak", st.bestStreak + (st.bestStreak === 1 ? " day" : " days")],
    ["Loot found", st.loot],
    ["Badges", `${Object.keys(S.badges).length}/${BADGES.length}`],
  ];
  for (const [k, v] of items) {
    const d = el("div", "tile");
    d.append(el("span", "tv", String(v)), el("span", "tk", k));
    wrap.append(d);
  }
  box.append(wrap);
}

function xpChart(box: HTMLElement, st: Stats, days: string[], t: string): void {
  box.append(el("h2", "", `XP per day · last ${CHART_DAYS} days`));
  const max = Math.max(10, ...days.map((d) => st.xpByDay[d] || 0));
  const bars = el("div", "chart bars");
  for (const d of days) {
    const v = st.xpByDay[d] || 0;
    const { col, label } = chartCol(`${fmtDay(d)}: ${v} XP, ${st.countByDay[d] || 0} quests`, d, t);
    const bar = el("i", "bar-mark");
    bar.style.height = v ? Math.max(4, (v / max) * 100) + "%" : "0";
    const lane = el("div", "bar-lane"); // the bar's full height, with the label below it
    lane.append(bar);
    col.append(lane, label);
    bars.append(col);
  }
  box.append(bars);
}

/** The latest check-in's shape says which way the day went, so color is only a backup (#16). */
const MARKS: Record<MoodDirection, string> = {
  rose: "M8 2 14.5 13.5H1.5Z",
  fell: "M8 14 1.5 2.5H14.5Z",
  level: "M2 4H14V12H2Z",
  single: "M8 2.5A5.5 5.5 0 1 1 8 13.5 5.5 5.5 0 1 1 8 2.5Z",
};

function moodMark(direction: MoodDirection): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", `mark ${direction}`);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", MARKS[direction]);
  svg.append(path);
  return svg;
}

/** How many check-ins the tooltip lists; a busier day says how many came earlier. */
const TIP_CHECKS = 6;
const TIP_NOTE = 60;

const short = (s: string) => (s.length > TIP_NOTE ? s.slice(0, TIP_NOTE - 1).trimEnd() + "…" : s);
const checkLine = (m: Mood, note = m.note) =>
  `${fmtClock(m.at)}: ${m.v}/10 · ${moodLabel(m.v)}${note ? " · " + note : ""}`;

/** A day in words, e.g. "Tue, Dec 15: rose from 3 to 6". */
function dayHeading(d: string, { direction, first, last }: MoodDay): string {
  if (direction === "single") return fmtDay(d);
  const moved = direction === "level" ? `started and ended at ${last.v}` : `${direction} from ${first.v} to ${last.v}`;
  return `${fmtDay(d)}: ${moved}`;
}

/** The tooltip is kept short enough to fit a phone; a screen reader gets every check-in in full. */
function moodText(d: string, day: MoodDay | undefined): { tip: string; spoken: string } {
  if (!day) return { tip: `${fmtDay(d)}: no check-in`, spoken: `${fmtDay(d)}: no check-in` };
  const heading = dayHeading(d, day);
  const earlier = day.checks.length - TIP_CHECKS;
  const recent = day.checks.slice(-TIP_CHECKS).map((m) => checkLine(m, m.note && short(m.note)));
  return {
    tip: [heading, ...(earlier > 0 ? [`${earlier} earlier`] : []), ...recent].join("\n"),
    spoken: [heading, ...day.checks.map((m) => checkLine(m))].join(". "),
  };
}

function moodKey(): HTMLElement {
  const key = el("ul", "mood-key");
  const item = (sample: Element, text: string) => {
    const li = el("li");
    li.append(sample, el("span", "", text));
    key.append(li);
  };
  item(moodMark("rose"), "Rose");
  item(moodMark("fell"), "Fell");
  item(moodMark("level"), "Ended where it started");
  item(el("i", "dot"), "Earlier that day");
  return key;
}

const lanePos = (v: number) => ((v - 1) / 9) * 100;

function moodLane(day: MoodDay | undefined): HTMLElement {
  const lane = el("div", "lane");
  if (!day) return lane;
  if (day.high > day.low) {
    const range = el("i", "range");
    range.style.bottom = `${lanePos(day.low)}%`;
    range.style.height = `${lanePos(day.high) - lanePos(day.low)}%`;
    lane.append(range);
  }
  for (const m of day.checks.slice(0, -1)) {
    const dot = el("i", "dot");
    dot.style.bottom = `${lanePos(m.v)}%`;
    lane.append(dot);
  }
  const mark = moodMark(day.direction);
  mark.style.bottom = `${lanePos(day.last.v)}%`;
  lane.append(mark);
  return lane;
}

function moodChart(box: HTMLElement, st: Stats, days: string[], t: string): void {
  const moods = moodDays(S.moods);
  box.append(el("h2", "", `Mood · last ${CHART_DAYS} days`));
  if (!Object.keys(moods).length) {
    box.append(el("div", "empty", "No check-ins yet. Tap 📝 Log at the top whenever you like."));
    return;
  }
  const chart = el("div", "chart moods");
  for (const d of days) {
    const { tip, spoken } = moodText(d, moods[d]);
    const { col, label } = chartCol(tip, d, t, spoken);
    col.append(moodLane(moods[d]), label);
    chart.append(col);
  }
  const axis = el("div", "mood-axis");
  axis.append(el("span", "", "10"), el("span", "", "5"), el("span", "", "1"));
  const wrap = el("div", "mood-wrap");
  wrap.append(axis, chart);
  box.append(wrap);
  if (days.some((d) => (moods[d]?.checks.length ?? 0) > 1)) box.append(moodKey());

  // mood vs activity insight, once there's enough data on both sides
  const withQuest: number[] = [];
  const without: number[] = [];
  for (const [d, m] of Object.entries(moods)) if (m) ((st.countByDay[d] || 0) > 0 ? withQuest : without).push(m.last.v);
  if (withQuest.length >= 3 && without.length >= 3) {
    const avg = (a: number[]) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
    box.append(
      el(
        "p",
        "insight",
        `Average mood on days you finished a quest: ${avg(withQuest)} / 10. On days you didn't: ${avg(without)} / 10.`,
      ),
    );
  }
}

function badges(box: HTMLElement): void {
  box.append(el("h2", "", "Badges"));
  const grid = el("div", "badges");
  for (const [id, icon, name, desc] of BADGES) {
    const got = S.badges[id];
    const b = el("div", "badge" + (got ? " got" : ""));
    b.append(
      el("span", "bi", got ? icon : "🔒"),
      el("b", "", name),
      el("small", "", got ? `Earned ${new Date(got).toLocaleDateString()}` : desc),
    );
    grid.append(b);
  }
  box.append(grid);
}

function hallOfFame(box: HTMLElement, st: Stats, t: string): void {
  box.append(el("h2", "", "Hall of fame · your best days"));
  const best = Object.entries(st.xpByDay)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  if (!best.length) {
    box.append(el("div", "empty", "Your best days will show up here. The only person on this leaderboard is you."));
    return;
  }
  const ol = el("ol", "fame");
  best.forEach(([d, v], i) => {
    const li = el("li", d === t ? "now" : "");
    li.append(el("span", "rk", ["🥇", "🥈", "🥉", "4", "5"][i]), el("span", "", fmtDay(d)), el("b", "", `${v} XP`));
    ol.append(li);
  });
  box.append(ol);
}

function categories(box: HTMLElement, st: Stats): void {
  const entries = Object.entries(st.byCat).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return;
  box.append(el("h2", "", "Quests by area"));
  const max = entries[0][1];
  const cats = el("div", "cats");
  for (const [c, n] of entries) {
    const row = el("div", "cat");
    const track = el("div", "track");
    const fill = el("i");
    fill.style.width = (n / max) * 100 + "%";
    track.append(fill);
    row.append(el("span", "cn", c), track, el("span", "cv", String(n)));
    cats.append(row);
  }
  box.append(cats);
}

function describeEvent(e: LogEvent): string {
  switch (e.t) {
    case "quest":
      return `✓ ${e.name}${e.via === "claude" ? " · via Claude" : ""}`;
    case "freeze":
      return e.step ? `🧊 Broke the freeze: ${e.step}` : "🧊 Broke the freeze";
    case "badge":
      return `🏅 Badge: ${e.name}`;
    case "mood":
      return [`◐ Mood ${String(e.v)}/10 · ${moodLabel(e.v)}`, describeExtras(e), e.note].filter(Boolean).join(" · ");
  }
}

function activityLog(box: HTMLElement, t: string): void {
  box.append(el("h2", "", "Activity log"));
  if (!S.log.length) box.append(el("div", "empty", "Everything you do will be logged here."));
  const ul = el("ul", "log");
  let lastDay = "";
  for (const e of S.log.slice(0, 60)) {
    if (e.day !== lastDay) {
      lastDay = e.day;
      ul.append(el("li", "log-day", e.day === t ? "Today" : fmtDay(e.day)));
    }
    const li = el("li");
    li.append(el("span", "lt", fmtClock(e.at)), el("span", "lx", describeEvent(e)));
    if (e.t === "mood" && e.media && hasLocalMedia(e.media)) {
      const img = el("img", "log-pic");
      img.alt = `Picture with your check-in at ${fmtClock(e.at)}`;
      void showPhoto(img, e.media);
      li.append(img);
    }
    if (e.xp) li.append(el("span", "xp", "+" + e.xp));
    if (e.t === "mood") {
      const edit = el("button", "log-edit", "✎");
      edit.type = "button";
      edit.setAttribute("aria-label", `Edit mood check-in at ${fmtClock(e.at)}`);
      edit.onclick = () => {
        openMoodEditor(e.at);
      };
      li.append(edit);
    }
    ul.append(li);
  }
  box.append(ul);
}

/** Write to a future hard day. Notes come back as memory drops, most often on low days. */
function notesFromPastYou(box: HTMLElement): void {
  box.append(el("h2", "", "Notes from past you"));
  const form = el("form", "note-form");
  const label = el("label", "", "Write one on a good day. It comes back when you need it.");
  const text = el("textarea");
  text.id = "pastNote";
  text.rows = 2;
  text.maxLength = NOTE_MAX;
  text.placeholder = "You've come back before. You will again.";
  label.htmlFor = "pastNote";
  const btn = el("button", "btn small", "Save note");
  btn.type = "submit";
  form.append(label, text, btn);
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!addNote(S, text.value, when())) return;
    save();
    render();
  };
  box.append(form);
  const notes = S.notes ?? [];
  if (!notes.length) return;
  const ul = el("ul", "notes");
  for (const n of notes) {
    const li = el("li");
    const del = el("button", "note-del", "×");
    del.type = "button";
    del.setAttribute("aria-label", `Delete note from ${fmtDay(n.day)}`);
    del.onclick = () => {
      deleteNote(S, n.at);
      save();
      render();
    };
    li.append(el("span", "note-day", fmtDay(n.day)), el("span", "note-text", n.text), del);
    ul.append(li);
  }
  box.append(ul);
}

export function renderJourney(box: HTMLElement, t: string): void {
  const st = computeStats(S, t);
  const days = Array.from({ length: CHART_DAYS }, (_, i) => addDays(t, i - (CHART_DAYS - 1)));
  const share = el("button", "btn share-btn", "📤 Share how I'm doing");
  share.type = "button";
  share.onclick = openShare;
  box.append(share);
  const recap = recapCard(t);
  if (recap) box.append(recap);
  tiles(box, st);
  summarySection(box, t);
  xpChart(box, st, days, t);
  moodChart(box, st, days, t);
  medJourneySection(box, render);
  tagPatternsSection(box);
  badges(box);
  momentsSection(box);
  notesFromPastYou(box);
  hallOfFame(box, st, t);
  categories(box, st);
  activityLog(box, t);
}

/** One shared tooltip for every chart column (hover, focus or tap). */
export function initChartTooltips(): void {
  const tip = el("div", "chart-tip");
  tip.hidden = true;
  document.body.append(tip);
  const colFrom = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>(".chart .col") : null);
  const place = (c: HTMLElement) => {
    const r = c.getBoundingClientRect();
    tip.textContent = c.dataset.tip ?? "";
    tip.hidden = false;
    // Measured from the corner, so the tip gets its full width. Above the column if it fits, else below.
    tip.style.left = tip.style.top = "0";
    const { width, height } = tip.getBoundingClientRect();
    const keepIn = (at: number, size: number, room: number) => Math.max(8, Math.min(at, room - size - 8));
    const above = r.top - 6 - height;
    tip.style.left = keepIn(r.left + r.width / 2 - width / 2, width, innerWidth) + "px";
    tip.style.top = keepIn(above >= 8 ? above : r.bottom + 6, height, innerHeight) + "px";
  };
  const show = (e: Event) => {
    const c = colFrom(e);
    if (!c) return;
    place(c);
  };
  const hide = () => (tip.hidden = true);
  /** Goes back to the day that has the focus, if it's on screen, or closes. A closed tip stays closed. */
  const rest = (focused: string) => {
    if (tip.hidden) return;
    const c = document.querySelector<HTMLElement>(`.chart .col${focused}`);
    const r = c?.getBoundingClientRect();
    if (c && r && r.bottom > 0 && r.top < innerHeight) place(c);
    else hide();
  };
  document.addEventListener("pointerover", show);
  document.addEventListener("focusin", show);
  document.addEventListener("click", show); // a second tap on the same day, after a scroll hid the tip
  document.addEventListener("focusout", hide);
  document.addEventListener("keydown", (e) => e.key === "Escape" && hide());
  document.addEventListener("pointerout", (e) => {
    // A mouse passing by gives way to the day the keyboard is on.
    if (colFrom(e)) rest(":focus-visible");
  });
  // Tabbing to a day scrolls the page by itself, so a focused day keeps its tip through a scroll.
  document.addEventListener("scroll", () => rest(":focus"), { passive: true });
}
