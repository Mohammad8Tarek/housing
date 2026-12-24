// Residents' documents that have run out or will soon: the ID card, the
// passport and the work contract.
//
// Each profile can hold an ID card expiry (id_expiry_date), a passport expiry
// (passport_expiry_date) and a contract end (contract_end_date). Housing
// staff see every document of a current resident (profile ACTIVE or on
// VACATION) that has already expired or expires within the property's
// document_expiry_alert_days (default 30, 0 = off): as a bell notification,
// in the "Expiring documents" report and in the nightly housing report.
//
// A contract is left out when it is open-ended (open_contract) or the profile
// is third-party staff, whose contract end is not an HR contract.
//
// The new columns are read through to_jsonb() so a tenant that has not run
// the migration yet returns nothing instead of failing. The SQL only ever
// embeds a clamped integer and a validated YYYY-MM-DD date, so it is safe to
// pass through sql.raw().
import { cairoToday } from "./maintenance-daily-report.js";

/** Default for settings.document_expiry_alert_days; 0 turns the alert off. */
export const DEFAULT_DOCUMENT_ALERT_DAYS = 30;
export const MAX_DOCUMENT_ALERT_DAYS = 180;

export type DocumentKind = "id" | "passport" | "contract";

export const DOCUMENT_LABELS: Record<DocumentKind, { ar: string; en: string }> =
  {
    id: { ar: "البطاقة / الهوية", en: "ID card" },
    passport: { ar: "جواز السفر", en: "Passport" },
    contract: { ar: "عقد العمل", en: "Contract" },
  };

/** Normalises a stored setting to 0 (off) or 1..180 days. */
export function normalizeDocumentAlertDays(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "")
    return DEFAULT_DOCUMENT_ALERT_DAYS;
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, MAX_DOCUMENT_ALERT_DAYS);
}

/** YYYY-MM-DD `days` calendar days after `today` (both YYYY-MM-DD). */
export function daysAfter(today: string, days: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole calendar days from `today` to `date` (negative once expired). */
export function daysUntil(date: string, today: string): number {
  const a = Date.parse(`${today}T00:00:00Z`);
  const b = Date.parse(`${String(date).slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export interface DocumentDates {
  idExpiryDate: string | null;
  passportExpiryDate: string | null;
  contractEndDate: string | null;
  openContract: boolean;
}

/**
 * The document dates for someone's profile in the hotel they move to.
 * `existing` is the profile that hotel already has of them, if any: a date the
 * old hotel never entered keeps what is there. The contract end and the
 * open-contract flag go together, since an open contract has no end date.
 */
export function documentDatesForMove(
  source: DocumentDates,
  existing?: DocumentDates | null,
): DocumentDates {
  const contract =
    source.openContract || source.contractEndDate || !existing
      ? source
      : existing;
  return {
    idExpiryDate: source.idExpiryDate || existing?.idExpiryDate || null,
    passportExpiryDate:
      source.passportExpiryDate || existing?.passportExpiryDate || null,
    openContract: contract.openContract,
    contractEndDate: contract.openContract
      ? null
      : contract.contractEndDate || null,
  };
}

function assertDate(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`Bad date: ${v}`);
  return v;
}

function assertDays(days: number): number {
  const n = Math.trunc(days);
  if (!Number.isFinite(n) || n < 1 || n > MAX_DOCUMENT_ALERT_DAYS) {
    throw new Error(`Bad document alert days: ${days}`);
  }
  return n;
}

/** The resident's current room, for listing (one row per profile). */
const ROOM_JOIN = `
  LEFT JOIN LATERAL (
    SELECT r.room_number, b.name AS building_name
    FROM assignments a
    JOIN rooms r ON r.id = a.room_id
    LEFT JOIN buildings b ON b.id = r.building_id
    WHERE a.profile_id = p.id
      AND upper(a.status) IN ('ACTIVE', 'VACATION', 'OCCUPIED_VACATION')
    ORDER BY a.id DESC LIMIT 1
  ) room ON true`;

/**
 * One row per (current resident, document with a date): `d.kind` and the
 * raw date `d.raw`, with the profile as `p`. Tenant search_path.
 */
function documentsFrom(withRoom = false): string {
  return `
  FROM profiles p${withRoom ? ROOM_JOIN : ""}
  CROSS JOIN LATERAL (VALUES
    ('id', to_jsonb(p) ->> 'id_expiry_date'),
    ('passport', to_jsonb(p) ->> 'passport_expiry_date'),
    ('contract', CASE
       WHEN coalesce(p.open_contract, false)
         OR upper(coalesce(p.employment_type, '')) = 'THIRD_PARTY' THEN NULL
       ELSE p.contract_end_date END)
  ) AS d(kind, raw)
  WHERE upper(coalesce(p.status, '')) IN ('ACTIVE', 'VACATION')
    AND left(coalesce(d.raw, ''), 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;
}

/** Due = already expired, or expiring within `days` days of `today`. */
function dueCondition(days: number, today: string): string {
  const cutoff = daysAfter(assertDate(today), assertDays(days));
  return `left(d.raw, 10) <= '${cutoff}'`;
}

/**
 * Counts for one property: documents due (expired or within `days`), how
 * many of them have already expired, and how many people they belong to.
 */
export function dueDocumentsCountSql(
  days: number,
  today: string = cairoToday(),
): string {
  const t = assertDate(today);
  return `
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE left(d.raw, 10) < '${t}')::int AS expired,
           count(DISTINCT p.id)::int AS people
    ${documentsFrom()}
      AND ${dueCondition(days, t)}`;
}

/**
 * Due documents for one property with the resident's room, soonest (most
 * overdue) first.
 */
export function dueDocumentsListSql(
  days: number,
  today: string = cairoToday(),
  limit = 500,
): string {
  const t = assertDate(today);
  const cap = Math.max(1, Math.min(5000, Math.trunc(limit) || 500));
  return `
    SELECT p.id AS profile_id, p.profile_id AS code,
           p.first_name, p.last_name, p.first_name_ar, p.last_name_ar,
           p.department, d.kind, left(d.raw, 10) AS expiry_date,
           room.room_number, room.building_name
    ${documentsFrom(true)}
      AND ${dueCondition(days, t)}
    ORDER BY left(d.raw, 10) ASC, p.id ASC, d.kind ASC
    LIMIT ${cap}`;
}

/**
 * Reads settings.document_expiry_alert_days without failing on a schema that
 * has not run the migration yet (falls back to the default).
 */
export const DOCUMENT_ALERT_DAYS_SETTING_SQL = `
  SELECT to_jsonb(s) -> 'document_expiry_alert_days' AS days FROM settings s LIMIT 1`;

/** Address of the report listing the documents the bell counts. */
export function dueDocumentsReportUrl(days: number, allProperties = false) {
  return `/reports?tab=expiring_documents&status=due_${days}${
    allProperties ? "&propertyId=all" : ""
  }`;
}
