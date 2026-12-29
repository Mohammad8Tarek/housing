import { describe, expect, it, vi } from "vitest";
import { isStaleBuildError, reloadForNewBuild } from "../stale-build";

const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
};

describe("isStaleBuildError", () => {
  it("recognises a missing page file in every browser", () => {
    for (const message of [
      "Failed to fetch dynamically imported module: https://x.test/assets/index-OLD.js",
      "error loading dynamically imported module: https://x.test/assets/index-OLD.js",
      "Importing a module script failed.",
      "Unable to preload CSS for /assets/index-OLD.css",
    ])
      expect(isStaleBuildError(new TypeError(message))).toBe(true);
  });
  it("leaves real page errors alone", () => {
    expect(
      isStaleBuildError(
        new TypeError("Cannot read properties of undefined (reading 'name')"),
      ),
    ).toBe(false);
    expect(isStaleBuildError(null)).toBe(false);
  });
});

describe("reloadForNewBuild", () => {
  it("reloads once, then not again right away", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    expect(reloadForNewBuild(1_000_000, storage, reload)).toBe(true);
    expect(reloadForNewBuild(1_005_000, storage, reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForNewBuild(1_020_000, storage, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
