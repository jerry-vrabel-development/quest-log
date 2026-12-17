import { describe, expect, it } from "vitest";
import { MAX_STATE_BYTES, byteLength, percentUsed } from "../../src/core/room";

describe("room for sync", () => {
  it("counts bytes, as the database does, not characters", () => {
    expect(byteLength("abc")).toBe(3);
    expect(byteLength("é→🥾")).toBe(2 + 3 + 4);
  });

  it("says how much is used, rounded down so it never claims to be full early", () => {
    expect(percentUsed(0)).toBe(0);
    expect(percentUsed(MAX_STATE_BYTES - 1)).toBe(99);
    expect(percentUsed(MAX_STATE_BYTES)).toBe(100);
  });
});
