// Days a stay has lasted, counted in calendar days. A stay that is still open
// (in house or on vacation) counts up to today; a closed one up to its
// check-out. The expected check-out date is a plan, not a day stayed, so it is
// never used.
const OPEN_STATUSES = new Set(["ACTIVE", "VACATION", "OCCUPIED_VACATION"]);
const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(value: string | Date): number | null {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / DAY_MS,
  );
}

export function stayDaysInHouse(
  checkInDate: string | Date | null | undefined,
  checkOutDate: string | Date | null | undefined,
  status: string | null | undefined,
  now: Date = new Date(),
): number {
  if (!checkInDate) return 0;
  const start = dayNumber(checkInDate);
  if (start == null) return 0;
  const isOpen = OPEN_STATUSES.has(String(status || "").toUpperCase());
  const end =
    !isOpen && checkOutDate ? dayNumber(checkOutDate) : dayNumber(now);
  if (end == null) return 0;
  return Math.max(0, end - start);
}
