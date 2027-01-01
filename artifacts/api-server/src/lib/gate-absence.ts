// Residents who still hold a bed but have not passed the gate for N days.
//
// The gate (QR scans and gate devices) writes every entry and exit to the
// property's own gate_logs table. When an active resident has no scan at all
// for `days` days, their bed is probably empty in practice: they left without
// a check-out, or they sleep somewhere else. Housing managers see them as an
// In-House filter, a bell notification and a section of the nightly housing
// report, then check out, mark a vacation or follow up.
//
// Kept out of the list so the alert stays trustworthy:
// - the whole property, when its gate logged nothing in the last 30 days
//   (no gate in use there, so silence means nothing);
// - residents checked in less than `days` days ago;
// - residents on vacation now, or back from one less than `days` days ago.
//
// The SQL below is written for a tenant query whose FROM/JOIN exposes the
// tenant tables as `assignments` and `profiles` (as Drizzle names them). It
// only ever embeds a clamped integer and a validated YYYY-MM-DD date, so it is
// safe to pass through sql.raw().
import { cairoToday } from "./maintenance-daily-report.js";
import { hotelDaySql } from "./day-filter.js";

/** Default for settings.absence_alert_days; 0 turns the check off. */
export const DEFAULT_ABSENCE_ALERT_DAYS = 7;
export const MAX_ABSENCE_ALERT_DAYS = 90;
/** A property whose gate logged nothing for this long is treated as gate-less. */
export const GATE_ACTIVE_WINDOW_DAYS = 30;

/** Normalises a stored setting to 0 (off) or 1..90 days. */
export function normalizeAbsenceDays(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "")
    return DEFAULT_ABSENCE_ALERT_DAYS;
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, MAX_ABSENCE_ALERT_DAYS);
}

/** YYYY-MM-DD `days` calendar days before `today` (both YYYY-MM-DD). */
export function daysBefore(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function assertDate(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`Bad date: ${v}`);
  return v;
}

function assertDays(days: number): number {
  const n = Math.trunc(days);
  if (!Number.isFinite(n) || n < 1 || n > MAX_ABSENCE_ALERT_DAYS) {
    throw new Error(`Bad absence days: ${days}`);
  }
  return n;
}

/** Scans that belong to the row's resident (by profile id or employee code). */
const OWN_SCAN = `(gl.profile_id = profiles.id OR gl.employee_id = profiles.profile_id)`;

/**
 * WHERE condition (no leading AND) that is true for an ACTIVE assignment whose
 * resident has not passed the gate for `days` days. The caller still filters
 * on assignments.status = 'ACTIVE'.
 */
export function absentResidentConditionSql(
  days: number,
  today: string = cairoToday(),
): string {
  const n = assertDays(days);
  const t = assertDate(today);
  const cutoff = daysBefore(t, n);
  return `(
    profiles.id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM gate_logs gl_any
      WHERE gl_any.scanned_at >= now() - interval '${GATE_ACTIVE_WINDOW_DAYS} days'
    )
    AND upper(coalesce(profiles.status, '')) <> 'VACATION'
    AND ${hotelDaySql("assignments.check_in_date")} <= '${cutoff}'
    AND NOT (
      coalesce(profiles.vacation_start_date, '') <> ''
      AND left(profiles.vacation_start_date, 10) <= '${t}'
      AND left(coalesce(nullif(profiles.vacation_end_date, ''), '9999-12-31'), 10) > '${cutoff}'
    )
    AND NOT EXISTS (
      SELECT 1 FROM profile_vacations pv
      WHERE pv.profile_id = profiles.id
        AND upper(coalesce(pv.status, '')) NOT IN ('CANCELLED', 'CANCELED')
        AND left(pv.start_date, 10) <= '${t}'
        AND left(coalesce(nullif(pv.actual_return_date, ''), pv.end_date), 10) > '${cutoff}'
    )
    AND NOT EXISTS (
      SELECT 1 FROM gate_logs gl
      WHERE ${OWN_SCAN}
        AND gl.scanned_at >= now() - interval '${n} days'
    )
  )`;
}

/** Time of the resident's last gate scan (NULL when never scanned). */
export const LAST_GATE_SCAN_AT_SQL = `(
  SELECT max(gl.scanned_at) FROM gate_logs gl WHERE ${OWN_SCAN}
)`;

/** Direction ('IN' | 'OUT') of the resident's last gate scan. */
export const LAST_GATE_DIRECTION_SQL = `(
  SELECT gl.direction FROM gate_logs gl WHERE ${OWN_SCAN}
  ORDER BY gl.scanned_at DESC, gl.id DESC LIMIT 1
)`;

/**
 * Full query listing absent residents for one property (run inside the
 * property's tenant search_path). Ordered longest-silent first.
 */
export function absentResidentsListSql(
  days: number,
  today: string = cairoToday(),
  limit = 500,
): string {
  const cap = Math.max(1, Math.min(5000, Math.trunc(limit) || 500));
  return `
    SELECT assignments.id AS assignment_id,
           profiles.id AS profile_id,
           profiles.profile_id AS employee_code,
           profiles.first_name, profiles.last_name,
           profiles.department,
           rooms.room_number, assignments.bed_number,
           buildings.name AS building_name,
           ${hotelDaySql("assignments.check_in_date")} AS check_in_date,
           ${LAST_GATE_SCAN_AT_SQL} AS last_scan_at,
           ${LAST_GATE_DIRECTION_SQL} AS last_direction
    FROM assignments
    JOIN profiles ON profiles.id = assignments.profile_id
    LEFT JOIN rooms ON rooms.id = assignments.room_id
    LEFT JOIN buildings ON buildings.id = rooms.building_id
    WHERE assignments.status = 'ACTIVE'
      AND ${absentResidentConditionSql(days, today)}
    ORDER BY last_scan_at ASC NULLS FIRST, assignments.check_in_date ASC
    LIMIT ${cap}`;
}

/** Count of absent residents for one property (tenant search_path). */
export function absentResidentsCountSql(
  days: number,
  today: string = cairoToday(),
): string {
  return `
    SELECT count(*)::int AS count
    FROM assignments
    JOIN profiles ON profiles.id = assignments.profile_id
    WHERE assignments.status = 'ACTIVE'
      AND ${absentResidentConditionSql(days, today)}`;
}

/**
 * Reads settings.absence_alert_days without failing on a schema that has not
 * run the migration yet (falls back to the default).
 */
export const ABSENCE_DAYS_SETTING_SQL = `
  SELECT to_jsonb(s) -> 'absence_alert_days' AS days FROM settings s LIMIT 1`;

/** Whole days between a scan time and now, for display (null if never). */
export function daysSince(
  at: string | Date | null | undefined,
  now = new Date(),
): number | null {
  if (!at) return null;
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}
