import { describe, expect, it } from "vitest";
import { PACK_PREFIX, packState, unpackState } from "../../src/core/pack";

/** A year of a busy record: 3,000 quests with real-looking names, areas and days. */
function busyLog(): string {
  const names = ["Walk Bash", "Dishes", "Email the landlord", "Stretch", "Paint for 20 minutes", "Apply to one job"];
  const areas = ["Pet", "Home", "Money", "Health", "Art", "Work"];
  const log = Array.from({ length: 3000 }, (_, i) => ({
    t: "quest",
    at: 1_760_000_000_000 + i * 9_000_000,
    day: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
    id: i,
    name: `${names[i % names.length]} ${String(i % 7)}`,
    g: areas[i % areas.length],
    xp: [5, 10, 15, 20, 25][i % 5],
  }));
  return JSON.stringify({ quests: [], log, vault: "x".repeat(0) });
}

describe("packState / unpackState", () => {
  it("gives back exactly the text it was given, emoji and all", async () => {
    const text = JSON.stringify({ quests: [{ name: "Café ☕ → 🥾", note: 'quote " and \\n' }] });
    const packed = await packState(text);
    expect(packed.startsWith(PACK_PREFIX)).toBe(true);
    expect(await unpackState(packed)).toBe(text);
  });

  it("reads a row saved before packing, as it is", async () => {
    const old = JSON.stringify({ quests: [], xp: 40 });
    expect(await unpackState(old)).toBe(old);
  });

  it("makes a busy year's log at least 5 times smaller", async () => {
    const text = busyLog();
    const packed = await packState(text);
    expect(packed.length * 5).toBeLessThan(text.length);
  });

  it("refuses a damaged packed row instead of returning garbage", async () => {
    const packed = await packState(JSON.stringify({ quests: [] }));
    await expect(unpackState(packed.slice(0, -8) + "AAAAAAAA")).rejects.toThrow();
  });
});
