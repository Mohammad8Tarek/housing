import { calendarDaysBetween } from "@workspace/dates";
// Days a stay has lasted, counted in calendar days. A stay that is still open
// (in house or on vacation) counts up to today; a closed one up to its
// check-out. The expected check-out date is a plan, not a day stayed, so it is
// never used.
const OPEN_STATUSES = new Set(["ACTIVE", "VACATION", "OCCUPIED_VACATION"]);

export function stayDaysInHouse(
  checkInDate: string | Date | null | undefined,
  checkOutDate: string | Date | null | undefined,
  status: string | null | undefined,
  now: Date = new Date(),
): number {
  if (!checkInDate) return 0;
  const isOpen = OPEN_STATUSES.has(String(status || "").toUpperCase());
  const end = !isOpen && checkOutDate ? checkOutDate : now;
  return Math.max(0, calendarDaysBetween(checkInDate, end) ?? 0);
}
