// Report: residents' documents (ID card, passport, contract) by expiry.
//
// One row per document with a date, for current residents (profile ACTIVE or
// on VACATION). A contract is left out when it is open-ended or the profile
// is third-party staff. Mirrors api-server lib/document-expiry.ts, which
// counts the same documents for the bell and the nightly email.
//
// Status filter:
//   all       every recorded document
//   expired   already expired
//   due_N     expired or expiring within N days (the bell links here with
//             the property's alert window)
//   valid     not expired yet
import { formatDate } from "../date-utils";
import {
  getProfileDisplayName,
  getProfileDisplayJobTitle,
  getProfileDisplayDepartment,
} from "../profile-display-utils";
import { todayISO } from "@workspace/dates";
import type { ReportProcessorContext } from "./context";
import { matchesGender } from "./context";

export type ResidentDocumentKind = "id" | "passport" | "contract";

const KIND_ORDER: ResidentDocumentKind[] = ["id", "passport", "contract"];

export const RESIDENT_DOCUMENT_LABELS: Record<
  ResidentDocumentKind,
  { ar: string; en: string }
> = {
  id: { ar: "البطاقة / الهوية", en: "ID card" },
  passport: { ar: "جواز السفر", en: "Passport" },
  contract: { ar: "عقد العمل", en: "Contract" },
};

/** Default alert window when the property has not set one. */
export const DEFAULT_DOCUMENT_ALERT_DAYS = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/** True for a profile whose documents are watched (a current resident). */
export function isCurrentResident(p: any): boolean {
  const s = String(p?.status ?? "").toUpperCase();
  return s === "ACTIVE" || s === "VACATION";
}

/** The profile's documents that carry a usable expiry date. */
export function residentDocuments(
  p: any,
): { kind: ResidentDocumentKind; date: string }[] {
  const raw: Record<ResidentDocumentKind, unknown> = {
    id: p?.idExpiryDate ?? p?.id_expiry_date,
    passport: p?.passportExpiryDate ?? p?.passport_expiry_date,
    contract:
      p?.openContract ||
      String(p?.employmentType ?? "").toUpperCase() === "THIRD_PARTY"
        ? null
        : (p?.contractEndDate ?? p?.contract_end_date),
  };
  const out: { kind: ResidentDocumentKind; date: string }[] = [];
  for (const kind of KIND_ORDER) {
    const v = String(raw[kind] ?? "").trim();
    if (DATE_RE.test(v)) out.push({ kind, date: v.slice(0, 10) });
  }
  return out;
}

/** Today's date (YYYY-MM-DD) in `timeZone` when given, else the local one. */
export function todayIn(timeZone?: string, now: Date = new Date()): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(now);
      const get = (t: string) => parts.find((x) => x.type === t)?.value;
      const iso = `${get("year")}-${get("month")}-${get("day")}`;
      if (DATE_RE.test(iso)) return iso;
    } catch {
      // Unknown zone: fall back to the local date.
    }
  }
  return todayISO(now);
}

/** Whole calendar days from `today` to `date` (negative once expired). */
export function daysUntilDate(date: string, today: string): number {
  const a = Date.parse(`${today.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** Does a document `days` away from today pass the status filter? */
export function documentMatchesStatus(days: number, status: unknown): boolean {
  const s = String(status ?? "all");
  if (s === "all" || s === "") return true;
  if (s === "expired") return days < 0;
  if (s === "valid") return days >= 0;
  const m = /^due_(\d{1,3})$/.exec(s);
  if (m) return days <= Number(m[1]);
  return true;
}

export function processExpiringDocuments(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterStatus,
    filterDepartment,
    filterGender,
    filterNationality,
    filterCategory,
    profiles,
    assignments,
    buildingMap,
    roomMap,
    settings,
    applySearchAndDate,
  } = ctx;
  const today = ctx.today || todayIn(ctx.timeZone);
  const raw = Number(settings?.documentExpiryAlertDays);
  const window =
    Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DOCUMENT_ALERT_DAYS;

  const roomByProfile = new Map<any, any>();
  for (const a of assignments ?? []) {
    const st = String(a?.status ?? "").toUpperCase();
    if (st === "ACTIVE" || st === "VACATION" || st === "OCCUPIED_VACATION")
      roomByProfile.set(a.profileId, roomMap?.[a.roomId] ?? null);
  }

  const list: any[] = [];
  for (const p of profiles ?? []) {
    if (!isCurrentResident(p)) continue;
    if (filterDepartment !== "all" && p.department !== filterDepartment)
      continue;
    if (filterGender !== "all" && !matchesGender(p.gender, filterGender))
      continue;
    if (filterNationality !== "all" && p.nationality !== filterNationality)
      continue;
    const room = roomByProfile.get(p.id) ?? null;
    for (const doc of residentDocuments(p)) {
      if (
        filterCategory &&
        filterCategory !== "all" &&
        filterCategory !== doc.kind
      )
        continue;
      const days = daysUntilDate(doc.date, today);
      if (!documentMatchesStatus(days, filterStatus)) continue;
      const label = RESIDENT_DOCUMENT_LABELS[doc.kind];
      list.push({
        // Unique per row: a profile can have up to three documents.
        id: Number(p.id) * 10 + KIND_ORDER.indexOf(doc.kind) + 1,
        profileId: p.id,
        profileCode: p.profileId || `EMP-${p.id}`,
        fullName: getProfileDisplayName(p, ar),
        nationalId: p.nationalId || "—",
        department: getProfileDisplayDepartment(p, ar) || "—",
        jobTitle: getProfileDisplayJobTitle(p, ar) || "—",
        documentKind: doc.kind,
        documentType: ar ? label.ar : label.en,
        expiryDate: formatDate(doc.date, "—"),
        expiryIso: doc.date,
        daysRemaining: days,
        expStatus:
          days < 0
            ? ar
              ? "منتهي"
              : "Expired"
            : days <= window
              ? ar
                ? "ينتهي قريباً"
                : "Expiring soon"
              : ar
                ? "ساري"
                : "Valid",
        assignedRoom: room
          ? ar
            ? `غرفة ${room.roomNumber} (${buildingMap?.[room.buildingId] || ""})`
            : `Room ${room.roomNumber} (${buildingMap?.[room.buildingId] || ""})`
          : ar
            ? "بدون غرفة"
            : "No room",
      });
    }
  }
  list.sort(
    (a, b) =>
      a.daysRemaining - b.daysRemaining ||
      String(a.fullName).localeCompare(String(b.fullName)),
  );

  return applySearchAndDate(list, "expiryIso", (i) => [
    i.fullName,
    i.profileCode,
    i.nationalId,
    i.department,
    i.jobTitle,
    i.assignedRoom,
    i.documentType,
    i.expiryDate,
    i.expStatus,
  ]);
}
