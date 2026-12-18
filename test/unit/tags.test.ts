import { describe, expect, it } from "vitest";
import { cleanExtras, describeExtras } from "../../src/core/checkin";
import { editMood } from "../../src/core/moods";
import { splitState } from "../../src/core/privacy";
import { recordMood } from "../../src/core/rules";
import { MAX_TAGS, TAG_MAX, cleanTags, removeTag, renameTag, tagList } from "../../src/core/tags";
import type { State } from "../../src/core/types";
import { emptyState } from "../helpers/fixtures";

const day = "2026-12-17";
function withTags(...sets: string[][]): State {
  const S = emptyState();
  sets.forEach((tags, i) => recordMood(S, 5, "", { today: day, now: i + 1 }, { tags }));
  return S;
}
const tagsOf = (S: State) => [S.moods.map((m) => m.tags), S.log.map((e) => (e.t === "mood" ? e.tags : null))];

describe("cleanTags", () => {
  it("trims, squeezes spaces, and keeps the first spelling of each tag, whatever its case", () => {
    expect(cleanTags(["  Walked  Bash ", "walked bash", "Outside", "", "  "])).toEqual(["Walked Bash", "Outside"]);
  });

  it("keeps tags short and few, and ignores anything that isn't text", () => {
    const long = "x".repeat(TAG_MAX + 10);
    expect(cleanTags([long])).toEqual(["x".repeat(TAG_MAX)]);
    expect(cleanTags(Array.from({ length: 20 }, (_, i) => `t${String(i)}`))).toHaveLength(MAX_TAGS);
    expect(cleanTags("pain")).toEqual([]);
    expect(cleanTags([3, null, "pain"])).toEqual(["pain"]);
  });

  it("go with the other extras, and say what they are", () => {
    const extras = cleanExtras({ tags: ["pain", "Pain", "alone"], energy: 2 });
    expect(extras).toEqual({ energy: 2, tags: ["pain", "alone"] });
    expect(describeExtras(extras)).toBe("Energy: Low · Tags: pain, alone");
    expect(cleanExtras({ tags: [] })).toEqual({});
  });
});

describe("tagList", () => {
  it("lists every tag used, most used first, then by name, in the spelling used most", () => {
    const S = withTags(["outside", "Pain"], ["pain", "alone"], ["Pain"], ["outside"]);
    expect(tagList(S)).toEqual([
      ["Pain", 3],
      ["outside", 2],
      ["alone", 1],
    ]);
    expect(tagList(emptyState())).toEqual([]);
  });
});

describe("renaming and removing a tag", () => {
  it("renames it on every check-in and in the activity log, whatever its case", () => {
    const S = withTags(["Pain", "alone"], ["pain"]);
    expect(renameTag(S, "PAIN", "back pain")).toBe(2);
    expect(tagsOf(S)).toEqual([
      [["back pain", "alone"], ["back pain"]],
      [["back pain"], ["back pain", "alone"]],
    ]);
  });

  it("merges into a tag that already exists, without listing it twice", () => {
    const S = withTags(["sad", "low"]);
    renameTag(S, "sad", "Low");
    expect(S.moods[0]?.tags).toEqual(["Low"]); // the name you just typed
  });

  it("refuses an empty new name, and does nothing for a tag nobody used", () => {
    const S = withTags(["pain"]);
    expect(renameTag(S, "pain", "   ")).toBe(0);
    expect(renameTag(S, "nope", "x")).toBe(0);
    expect(S.moods[0]?.tags).toEqual(["pain"]);
  });

  it("removes it everywhere, and drops an empty list", () => {
    const S = withTags(["pain"], ["pain", "alone"]);
    expect(removeTag(S, "Pain")).toBe(2);
    expect(tagsOf(S)).toEqual([
      [undefined, ["alone"]],
      [["alone"], undefined],
    ]);
  });
});

describe("tags on a check-in", () => {
  it("can be changed in the mood editor, here and in the log", () => {
    const S = withTags(["pain"]);
    editMood(S, 1, { v: 5, note: "", tags: ["Outside", "outside", "alone"] });
    expect(tagsOf(S)).toEqual([[["Outside", "alone"]], [["Outside", "alone"]]]);
    editMood(S, 1, { v: 5, note: "", tags: [] });
    expect(tagsOf(S)).toEqual([[undefined], [undefined]]);
    editMood(S, 1, { v: 6, note: "" }); // not given: left as they are
    expect(S.moods[0]?.v).toBe(6);
  });

  it("are sealed with the check-in, never in what the server can read", () => {
    const { shared, secret } = splitState(withTags(["drank too much"]));
    expect(JSON.stringify(shared)).not.toContain("drank");
    expect(JSON.stringify(secret)).toContain("drank");
  });
});
