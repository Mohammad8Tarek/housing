// Text for the In-House "no gate activity" list: when the resident last
// passed the gate, and in which direction. The API sends lastGateScanAt
// (ISO time or null when never scanned) and lastGateDirection ('IN' | 'OUT').

/** Whole days since `at` (0 for less than a day), or null when never. */
export function daysSinceScan(
  at: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!at) return null;
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

export function gateActivityLabel(
  at: string | null | undefined,
  direction: string | null | undefined,
  ar: boolean,
  now: Date = new Date(),
): string {
  const days = daysSinceScan(at, now);
  if (days === null) {
    return ar
      ? "لم يمر على البوابة منذ التسكين"
      : "No gate scan since check-in";
  }
  const dir = String(direction || "").toUpperCase();
  const dirText =
    dir === "OUT"
      ? ar
        ? "خروج"
        : "going out"
      : dir === "IN"
        ? ar
          ? "دخول"
          : "coming in"
        : "";
  const when = ar
    ? days === 0
      ? "اليوم"
      : days === 1
        ? "منذ يوم"
        : days === 2
          ? "منذ يومين"
          : `منذ ${days} يوم`
    : days === 0
      ? "today"
      : days === 1
        ? "1 day ago"
        : `${days} days ago`;
  if (ar) {
    return `آخر مرور على البوابة ${when}${dirText ? ` (${dirText})` : ""}`;
  }
  return `Last gate scan ${when}${dirText ? `, ${dirText}` : ""}`;
}
