/** The year-end recap (#36): a card in Journey, and the chest it opens. It never opens by itself. */
import { describeMoment } from "../core/moments";
import { buildRecap, hasYear, recapYear, type Recap } from "../core/recap";
import { BADGES } from "../core/stats";
import { CHEST_OPEN_MS, chestArt } from "./celebration";
import { confetti, prefersReducedMotion } from "./confetti";
import { el, fmtDay, fmtMonthDay } from "./dom";
import { momentMedia } from "./moments";
import { buzz, playReward } from "./sound";
import { S } from "./store";

interface Screen {
  title: string;
  content: (Node | string)[];
}

const BADGES_SHOWN = 6;

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;
const line = (text: string) => el("p", "", text);

function bullets(items: string[]): HTMLElement {
  const ul = el("ul", "recap-list");
  for (const x of items) ul.append(el("li", "", x));
  return ul;
}

const badgeLabel = (name: string) => {
  const icon = BADGES.find(([, , n]) => n === name)?.[1];
  return icon ? `${icon} ${name}` : name;
};

/** Only the screens there's something to say on. */
function screens(r: Recap): Screen[] {
  const out: Screen[] = [];
  out.push({
    title: plural(r.quests, "quest"),
    content: [
      line(`${count(r.xp)} XP, over ${plural(r.activeDays, "day")}${r.since ? ` since ${fmtMonthDay(r.since)}` : ""}.`),
      line("You did that."),
    ],
  });
  if (r.areas.length > 1)
    out.push({ title: "Where it went", content: [bullets(r.areas.map(([a, n]) => `${a}: ${plural(n, "quest")}`))] });
  if (r.busiest)
    out.push({
      title: "Your biggest day",
      content: [
        line(`${fmtDay(r.busiest.day)}: ${plural(r.busiest.quests, "quest")}, including`),
        bullets(r.busiest.names),
      ],
    });
  if (r.wins.length) out.push({ title: "Some of your biggest wins", content: [bullets(r.wins)] });
  if (r.badges.length || r.bestLoot) {
    const content: Node[] = [];
    if (r.badges.length) {
      const more = r.badges.length - BADGES_SHOWN;
      const shown = r.badges.slice(0, BADGES_SHOWN).map(badgeLabel);
      content.push(
        line(`${plural(r.badges.length, "badge")}:`),
        bullets(more > 0 ? [...shown, `and ${count(more)} more`] : shown),
      );
    }
    if (r.bestLoot) content.push(line(`Your best loot: ${r.bestLoot.n} (${r.bestLoot.rar}).`));
    out.push({ title: "Found along the way", content });
  }
  if (r.comebacks)
    out.push({
      title: r.comebacks === 1 ? "You came back" : `You came back ${plural(r.comebacks, "time")}`,
      content: [line("Stopping was never the end of it.")],
    });
  if (r.keepsake) out.push(keepsakeScreen(r.keepsake));
  return out;
}

function keepsakeScreen(k: NonNullable<Recap["keepsake"]>): Screen {
  if ("note" in k) return { title: "A note from you", content: [line(k.note), el("p", "hint", fmtDay(k.day))] };
  const { headline, detail } = describeMoment(k.moment);
  const media = el("div", "chest-memory-media");
  momentMedia(media, k.moment);
  return {
    title: "A moment you kept",
    content: [media, line(headline), ...(detail ? [line(detail)] : []), el("p", "hint", fmtDay(k.moment.day))],
  };
}

function openRecap(r: Recap): void {
  const pages = screens(r);
  let at = 0;

  const overlay = el("dialog", "chest-overlay recap");
  overlay.setAttribute("aria-label", `Your ${String(r.year)}`);
  const card = el("div", "chest-card");
  const close = el("button", "icon-btn recap-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  const stage = el("div", "chest-stage");
  stage.append(el("div", "chest-rays"), chestArt());

  // A live region, so a screen reader hears each screen while the focus stays on Next.
  const page = el("div", "recap-page");
  page.setAttribute("aria-live", "polite");
  page.setAttribute("aria-atomic", "true");

  const back = el("button", "btn small", "Back");
  const step = el("span", "recap-step");
  const next = el("button", "btn", "Next");
  back.type = next.type = "button";
  const nav = el("div", "recap-nav");
  nav.append(back, step, next);
  card.append(close, stage, el("div", "chest-kicker", `Your ${String(r.year)}`), page, nav);
  overlay.append(card);
  document.body.append(overlay);

  const show = () => {
    const { title, content } = pages[at];
    page.replaceChildren(el("h2", "chest-title", title), ...content);
    stage.hidden = at > 0;
    step.textContent = `${String(at + 1)} of ${String(pages.length)}`;
    next.textContent = at === pages.length - 1 ? "Done" : "Next";
    if (at === 0 && document.activeElement === back) next.focus();
    back.hidden = at === 0;
    overlay.scrollTop = 0;
  };
  back.onclick = () => {
    at--;
    show();
  };
  next.onclick = () => {
    if (at === pages.length - 1) {
      overlay.close();
      return;
    }
    at++;
    show();
  };
  close.onclick = () => {
    overlay.close();
  };
  overlay.addEventListener("close", () => {
    overlay.remove();
  });

  overlay.showModal();
  show();
  next.focus();
  playReward("jackpot");
  buzz("jackpot");
  if (prefersReducedMotion()) {
    overlay.classList.add("opened");
    return;
  }
  setTimeout(() => {
    overlay.classList.add("opened");
    if (overlay.open) confetti(180, undefined, overlay);
  }, CHEST_OPEN_MS);
}

/** Opening the app with ?recap shows this year's card early, to try it before the season. */
const early = (): boolean => new URLSearchParams(location.search).has("recap");

export function recapCard(t: string): HTMLElement | null {
  const thisYear = Number(t.slice(0, 4));
  const year = recapYear(S, t) ?? (early() && hasYear(S, thisYear) ? thisYear : null);
  if (year === null) return null;
  const card = el("section", "recap-card");
  const title = el("h2", "", `Your ${String(year)} is ready`);
  title.id = "recapTitle";
  card.setAttribute("aria-labelledby", title.id);
  const open = el("button", "btn", `Open your ${String(year)}`);
  open.type = "button";
  open.onclick = () => {
    openRecap(buildRecap(S, year, t));
  };
  card.append(title, el("p", "", "A look back at what you did. Open it whenever you like, or not at all."), open);
  return card;
}
