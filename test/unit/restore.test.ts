import { describe, expect, it } from "vitest";
import { mergeState, splitState } from "../../src/core/privacy";
import { completeQuest, uncompleteQuest } from "../../src/core/rules";
import { upgradeState } from "../../src/core/state";
import { BADGES } from "../../src/core/stats";
import type { LogEvent, State } from "../../src/core/types";
import { emptyState, quest } from "../helpers/fixtures";

const day = "2026-12-16";
const AT = 1000;

/** Three wins logged in one call, as Claude does, with the first two entries then lost by the old sync. */
function damaged(): { before: State; after: State } {
  const S = emptyState({ quests: [1, 2, 3].map((id) => quest(id, { name: `Win ${String(id)}`, g: "Work", xp: 10 })) });
  for (const q of S.quests) completeQuest(S, q, { today: day, now: AT, via: "claude" });
  const after = structuredClone(S);
  after.log = after.log.filter((e) => e.t === "quest" && e.id === 3);
  return { before: S, after };
}
const names = (log: LogEvent[]) => log.flatMap((e) => (e.t === "quest" || e.t === "badge" ? [e.name] : []));

describe("restoring log entries the old sync dropped", () => {
  it("brings back each lost win as it was, without touching XP", () => {
    const { before, after } = damaged();
    const S = upgradeState(after);
    expect(S.log).toEqual(before.log);
    expect(S.xp).toBe(before.xp);
    expect(S.days).toEqual(before.days);
  });

  it("does it once: running again changes nothing, and it survives a sync", () => {
    const S = upgradeState(damaged().after);
    const once = structuredClone(S);
    expect(upgradeState(S)).toEqual(once);
    const { shared, secret } = splitState(S);
    expect(upgradeState(mergeState(shared, secret)).log).toEqual(once.log);
  });

  it("puts an entry back in its place in time", () => {
    const { after } = damaged();
    const at = (n: number, name: string): LogEvent => ({ t: "quest", at: n, day, id: 90 + n, name, g: "", xp: 5 });
    after.log = [at(2000, "later"), ...after.log, at(500, "earlier")];
    expect(names(upgradeState(after).log)).toEqual(["later", "Win 3", "Win 2", "Win 1", "earlier"]);
  });

  it("leaves a finished quest alone when nothing else was logged at that moment", () => {
    // Not this bug: perhaps its entry is simply older than the log goes back.
    const S = emptyState({ quests: [quest(1, { done: true, doneAt: 5 })], log: [] });
    expect(upgradeState(S).log).toEqual([]);
  });

  it("a check-in at the same moment is not a sign of a lost win", () => {
    const S = emptyState({
      quests: [quest(1, { done: true, doneAt: 5 })],
      log: [{ t: "mood", at: 5, day, v: 5, s: 10, note: "", xp: 5 }],
    });
    expect(upgradeState(S).log).toHaveLength(1);
  });

  it("a win you un-checked stays un-checked", () => {
    const { before } = damaged();
    const [first] = before.quests;
    uncompleteQuest(before, first);
    expect(names(upgradeState(before).log)).toEqual(["Win 3", "Win 2"]);
  });

  it("brings back a badge earned in the same moment as another", () => {
    const [a, b, c] = BADGES;
    const S = emptyState({
      badges: { [a[0]]: AT, [b[0]]: AT, [c[0]]: 7 },
      log: [{ t: "badge", at: AT, day, name: b[2] }],
    });
    expect(names(upgradeState(S).log).sort()).toEqual([a[2], b[2]].sort());
  });

  describe("the badge renamed from Bash's Best Friend to Best Friend", () => {
    const badge = (name: string, at = AT): LogEvent => ({ t: "badge", at, day, name });
    const earned = { "bash-bff": AT };

    it("isn't lost: it's in the log under its old name", () => {
      const S = emptyState({ badges: earned, log: [badge("Bash's Best Friend")] });
      expect(names(upgradeState(S).log)).toEqual(["Bash's Best Friend"]);
    });

    it("loses the copy that an earlier repair added, and keeps the original", () => {
      const log = [badge("Thaw", 2000), badge("Bash's Best Friend"), badge("Best Friend")];
      const S = upgradeState(emptyState({ badges: { ...earned, thaw: 2000 }, log }));
      expect(names(S.log)).toEqual(["Thaw", "Bash's Best Friend"]);
      expect(names(upgradeState(S).log)).toEqual(["Thaw", "Bash's Best Friend"]);
    });

    it("is left alone when it was earned under its new name", () => {
      const S = emptyState({ badges: earned, log: [badge("Best Friend")] });
      expect(names(upgradeState(S).log)).toEqual(["Best Friend"]);
    });
  });
});
