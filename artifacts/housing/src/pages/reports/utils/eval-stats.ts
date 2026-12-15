// Resident evaluation figures for the Analytics tab and its printed report,
// read from GET /api/evaluations/stats. The API answers with
// { totalResponses, averageRating, ratingCount, positive, negative, ... };
// the page used to read `total` / `average` (which never exist), so it always
// showed a made-up "4.8 / 5" and "0 evaluations".

export interface ReportEvalStats {
  /** Residents who answered at least one survey. */
  total: number;
  /** Rating answers the average is built from. */
  ratingCount: number;
  /** Real average (1 decimal), or null when nobody has rated yet. */
  average: number | null;
  positive: number;
  negative: number;
}

export const EMPTY_EVAL_STATS: ReportEvalStats = {
  total: 0,
  ratingCount: 0,
  average: null,
  positive: 0,
  negative: 0,
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function normalizeEvalStats(d: any): ReportEvalStats {
  if (!d || typeof d !== "object") return EMPTY_EVAL_STATS;
  // Older API builds have no ratingCount: sum it from the per-survey stats.
  const ratingCount =
    d.ratingCount != null
      ? num(d.ratingCount)
      : Array.isArray(d.templateStats)
        ? d.templateStats.reduce(
            (s: number, t: any) => s + num(t?.ratingCount),
            0,
          )
        : 0;
  const avg = num(d.averageRating);
  return {
    total: num(d.totalResponses),
    ratingCount,
    average: ratingCount > 0 && avg > 0 ? Math.round(avg * 10) / 10 : null,
    positive: num(d.positive),
    negative: num(d.negative),
  };
}

/** Several hotels' figures as one: counts added, average weighted by ratings. */
export function combineEvalStats(list: ReportEvalStats[]): ReportEvalStats {
  let total = 0;
  let ratingCount = 0;
  let ratingSum = 0;
  let positive = 0;
  let negative = 0;
  for (const s of list) {
    total += s.total;
    positive += s.positive;
    negative += s.negative;
    if (s.average != null && s.ratingCount > 0) {
      ratingCount += s.ratingCount;
      ratingSum += s.average * s.ratingCount;
    }
  }
  return {
    total,
    ratingCount,
    average:
      ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 10) / 10 : null,
    positive,
    negative,
  };
}

/** "4.3", or "—" when there are no ratings. */
export function formatAverageRating(stats: ReportEvalStats): string {
  return stats.average == null ? "—" : stats.average.toFixed(1);
}

/** Line under the score: what it is based on, or that nobody rated yet. */
export function ratingBasisLabel(stats: ReportEvalStats, ar: boolean): string {
  if (stats.average == null)
    return ar ? "لا توجد تقييمات بعد" : "No ratings yet";
  return ar
    ? `بناءً على ${stats.ratingCount} تقييم من ${stats.total} مقيم`
    : `Based on ${stats.ratingCount} ratings from ${stats.total} residents`;
}

/** Share of the rating answers, in whole percent (0 when none). */
export function ratingShare(part: number, stats: ReportEvalStats): number {
  return stats.ratingCount > 0
    ? Math.round((part / stats.ratingCount) * 100)
    : 0;
}
