import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { hotelDay, hotelDayRange } from "@workspace/dates";

/**
 * Conditions that keep a timestamp column within the given days, both
 * included. A day runs from midnight to midnight at the hotels, not in UTC.
 * A bound that is empty or not a date adds no condition.
 */
export function withinDays(
  column: AnyColumn,
  from: string | null | undefined,
  to: string | null | undefined,
): SQL[] {
  const first = hotelDay(from);
  const last = hotelDay(to);
  return [
    ...(first
      ? [
          sql`${column} >= ${hotelDayRange(first).start.toISOString()}::timestamptz`,
        ]
      : []),
    ...(last
      ? [
          sql`${column} <= ${hotelDayRange(last).end.toISOString()}::timestamptz`,
        ]
      : []),
  ];
}

/**
 * SQL for the hotels' day ("YYYY-MM-DD") of a text date column, which holds
 * either a plain date or a full timestamp. The same rule as `hotelDay`.
 */
export function hotelDaySql(column: string): string {
  return `(CASE WHEN ${column} ~ '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}.*(Z|[+-]\\d{2}(:?\\d{2})?)$' THEN to_char(${column}::timestamptz AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') ELSE left(${column}, 10) END)`;
}

/** `hotelDaySql` for a drizzle column. */
export function sqlHotelDay(column: AnyColumn): SQL {
  const [a, b, c, d] = hotelDaySql("\0").split("\0");
  return sql`${sql.raw(a!)}${column}${sql.raw(b!)}${column}${sql.raw(c!)}${column}${sql.raw(d!)}`;
}
