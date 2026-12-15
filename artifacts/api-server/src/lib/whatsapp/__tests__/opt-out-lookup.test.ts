import { describe, expect, it, vi } from "vitest";

const next: { rows?: unknown[]; error?: any } = {};
vi.mock("@workspace/db", () => ({
  pool: {
    query: async () => {
      if (next.error) throw next.error;
      return { rows: next.rows ?? [] };
    },
  },
}));

const { isOptedOut } = await import("../opt-out");
const PHONE = "01012345678";

describe("isOptedOut", () => {
  it("reads the opt-out list", async () => {
    next.error = undefined;
    next.rows = [{ "?column?": 1 }];
    expect(await isOptedOut(1, PHONE)).toBe(true);
    next.rows = [];
    expect(await isOptedOut(1, PHONE)).toBe(false);
  });

  it("treats a failed lookup as opted out (fails closed)", async () => {
    next.error = Object.assign(new Error("connection reset"), {
      code: "08006",
    });
    expect(await isOptedOut(1, PHONE)).toBe(true);
  });

  it("before the table exists nobody has opted out", async () => {
    next.error = Object.assign(new Error("relation does not exist"), {
      code: "42P01",
    });
    expect(await isOptedOut(1, PHONE)).toBe(false);
  });
});
