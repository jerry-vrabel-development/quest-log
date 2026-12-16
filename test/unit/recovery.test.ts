import { describe, expect, it } from "vitest";
import { RECOVERY_FILE, recoveryText } from "../../src/core/recovery";
import { CODE } from "../helpers/fixtures";

describe("recoveryText", () => {
  const text = recoveryText(CODE, "https://quests.test", "2026-12-16");

  it("holds the code on a line of its own, so it's easy to copy", () => {
    expect(text.split("\r\n")).toContain(CODE);
  });

  it("warns to keep it private before the code appears", () => {
    expect(text).toContain("KEEP THIS PRIVATE");
    expect(text.indexOf("KEEP THIS PRIVATE")).toBeLessThan(text.indexOf(CODE));
  });

  it("says where to use it, and when it was saved", () => {
    expect(text).toContain("https://quests.test");
    expect(text).toContain("Link with a code");
    expect(text).toContain("Saved on 2026-12-16");
  });

  it("is plain ASCII under 80 columns, so it opens and prints anywhere", () => {
    expect(text).toMatch(/^[\x20-\x7e\r\n]*$/);
    expect(Math.max(...text.split("\r\n").map((l) => l.length))).toBeLessThan(80);
    expect(RECOVERY_FILE).toBe("quest-log-sync-code.txt");
  });
});
