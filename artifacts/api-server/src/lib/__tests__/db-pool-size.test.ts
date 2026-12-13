import { describe, it, expect } from "vitest";
import { poolSizeFromEnv } from "@workspace/db";

// DB_POOL_MAX / DB_POOL_MIN let a small hosted database (free Supabase behind
// its session pooler) get a small pool; anything unset or invalid keeps the
// old defaults.
describe("poolSizeFromEnv", () => {
  it("uses the fallback when unset or empty", () => {
    expect(poolSizeFromEnv(undefined, 50)).toBe(50);
    expect(poolSizeFromEnv("", 50)).toBe(50);
    expect(poolSizeFromEnv("  ", 2)).toBe(2);
  });

  it("reads a whole number", () => {
    expect(poolSizeFromEnv("10", 50)).toBe(10);
    expect(poolSizeFromEnv(" 8 ", 50)).toBe(8);
  });

  it("ignores invalid values", () => {
    expect(poolSizeFromEnv("abc", 50)).toBe(50);
    expect(poolSizeFromEnv("-3", 50)).toBe(50);
    expect(poolSizeFromEnv("2.5", 2)).toBe(2);
  });
});
