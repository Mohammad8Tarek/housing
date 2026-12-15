import { describe, expect, it } from "vitest";
import {
  combineEvalStats,
  formatAverageRating,
  normalizeEvalStats,
  ratingBasisLabel,
  ratingShare,
} from "../utils/eval-stats";

describe("normalizeEvalStats", () => {
  it("shows no score (not a placeholder) when nobody has rated", () => {
    const s = normalizeEvalStats({
      totalTemplates: 2,
      totalResponses: 0,
      averageRating: 0,
      ratingCount: 0,
      positive: 0,
      negative: 0,
    });
    expect(s.average).toBeNull();
    expect(formatAverageRating(s)).toBe("—");
    expect(ratingBasisLabel(s, false)).toBe("No ratings yet");
    expect(ratingBasisLabel(s, true)).toBe("لا توجد تقييمات بعد");
    expect(ratingShare(0, s)).toBe(0);
  });

  it("reads the API's field names and shows the real average", () => {
    const s = normalizeEvalStats({
      totalResponses: 3,
      averageRating: 4.3,
      ratingCount: 10,
      positive: 7,
      negative: 1,
    });
    expect(s).toMatchObject({
      total: 3,
      ratingCount: 10,
      average: 4.3,
      positive: 7,
      negative: 1,
    });
    expect(formatAverageRating(s)).toBe("4.3");
    expect(ratingBasisLabel(s, false)).toBe(
      "Based on 10 ratings from 3 residents",
    );
    expect(ratingShare(7, s)).toBe(70);
  });

  it("falls back to the per-survey rating counts on an older API", () => {
    const s = normalizeEvalStats({
      totalResponses: 2,
      averageRating: 3.5,
      templateStats: [{ ratingCount: 2 }, { ratingCount: 2 }],
    });
    expect(s.ratingCount).toBe(4);
    expect(s.average).toBe(3.5);
  });

  it("handles a missing or error body", () => {
    expect(normalizeEvalStats(null).average).toBeNull();
    expect(normalizeEvalStats({ success: false }).average).toBeNull();
  });
});

describe("combineEvalStats (All Properties)", () => {
  it("adds counts and weights the average by each hotel's ratings", () => {
    const s = combineEvalStats([
      { total: 10, ratingCount: 30, average: 4, positive: 20, negative: 2 },
      { total: 5, ratingCount: 10, average: 2, positive: 1, negative: 6 },
      { total: 3, ratingCount: 0, average: null, positive: 0, negative: 0 },
    ]);
    expect(s).toEqual({
      total: 18,
      ratingCount: 40,
      average: 3.5,
      positive: 21,
      negative: 8,
    });
  });
  it("shows no score when no hotel has ratings", () => {
    expect(combineEvalStats([]).average).toBeNull();
  });
});
