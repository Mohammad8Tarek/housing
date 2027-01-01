// Nightly housing operations report per property: what happened in the
// accommodation today — who was housed (check-ins), who was moved (room
// transfers), who checked out — plus everyone currently living in breach of
// the housing policy (same engine the screens use), flagging whether each
// breach has an approved exception, and stays kept past their expected
// check-out date, and residents with no gate scan for the number of days set
// in policies (their bed may really be free), and residents' documents (ID
// card, passport, work contract) that are expired or expire within the
// window set in policies. Sent as a bilingual HTML email with a CSV
// attachment.
import cron from "node-cron";
import { sql } from "drizzle-orm";
import { db, propertiesTable, settingsTable, withTenant } from "@workspace/db";
import { checkPolicyCompliance } from "@workspace/report-rows";
import {
  createTransporter,
  describeSmtpError,
  isSmtpConfigured,
  sendMailWithRetry,
} from "./email-service.js";
import {
  REPORT_TIME_ZONE,
  cairoToday,
  parseRecipients,
  reportDueNow,
  reportLang,
  type ReportLang,
} from "./maintenance-daily-report.js";
import { logger } from "./logger.js";
import {
  LAST_GATE_DIRECTION_SQL,
  LAST_GATE_SCAN_AT_SQL,
  absentResidentConditionSql,
  absentResidentsCountSql,
  daysSince,
  normalizeAbsenceDays,
} from "./gate-absence.js";
import {
  DOCUMENT_LABELS,
  daysUntil,
  dueDocumentsCountSql,
  dueDocumentsListSql,
  normalizeDocumentAlertDays,
  type DocumentKind,
} from "./document-expiry.js";
import { hotelDay } from "@workspace/dates";

/** Most no-gate-activity rows listed in the email (the CSV gets the same). */
const NO_GATE_EMAIL_ROWS = 50;
/** Most expiring-document rows listed in the email (the CSV gets the same). */
const DOCUMENT_EMAIL_ROWS = 50;

export interface MovementRow {
  name: string;
  nameEn: string;
  code: string;
  room: string;
  building: string;
  detail: string; // bed / reason / from→to
  by: string;
}

export interface ViolationRow {
  name: string;
  nameEn: string;
  code: string;
  room: string;
  building: string;
  violations: { code: string; messageAr: string; messageEn: string }[];
  approved: boolean;
  approvedBy: string | null;
}

export interface NoGateRow {
  name: string;
  nameEn: string;
  code: string;
  room: string;
  building: string;
  lastScanAt: string | null; // ISO, null when never scanned since check-in
  daysSinceScan: number | null;
  direction: string | null; // 'IN' | 'OUT'
}

export interface DocumentRow {
  name: string;
  nameEn: string;
  code: string;
  room: string;
  building: string;
  kind: DocumentKind;
  expiryDate: string; // YYYY-MM-DD
  daysLeft: number; // negative once expired
}

export interface HousingDailyReport {
  propertyName: string;
  date: string; // YYYY-MM-DD (Cairo)
  checkIns: MovementRow[];
  transfers: MovementRow[];
  checkOuts: MovementRow[];
  violations: ViolationRow[];
  /**
   * Residents with no gate scan for `days` days (policies setting). Absent
   * when the check is off (0 days); `total` can exceed `rows.length`.
   */
  noGate?: { days: number; total: number; rows: NoGateRow[] };
  /**
   * Residents' documents expired or expiring within `days` (policies
   * setting). Absent when the alert is off (0 days).
   */
  documents?: {
    days: number;
    total: number;
    expired: number;
    rows: DocumentRow[];
  };
  summary: {
    checkIns: number;
    transfers: number;
    checkOuts: number;
    occupied: number; // residents currently in-house
    violations: number;
    unapprovedViolations: number;
  };
}

const rows = (res: any): any[] => (res as any)?.rows ?? res ?? [];
const fullName = (ar?: string, en?: string) => (ar || en || "").trim() || "—";
/** Cairo date of a text column that may be ISO or a bare YYYY-MM-DD. */
const cairoDate = (col: any) =>
  sql`(nullif(${col}, '')::timestamptz AT TIME ZONE ${REPORT_TIME_ZONE})::date`;

/**
 * Room moves on one Cairo day for one property. The log is a single shared
 * table (public.room_moves) holding every hotel's moves, so it must be
 * filtered by property_id; a move between hotels has a row in each hotel.
 */
export function roomMovesForDaySql(propertyId: number, date: string) {
  return sql`
      SELECT resident_name, resident_name_en, employee_id AS code, department,
             old_room_number, old_bed_number, old_building_name,
             new_room_number, new_bed_number, new_building_name,
             move_reason, action_by_username
      FROM public.room_moves
      WHERE property_id = ${propertyId}
        AND (created_at AT TIME ZONE ${REPORT_TIME_ZONE})::date = ${date}::date
      ORDER BY created_at ASC`;
}

/** Build today's housing operations report for one property (Cairo date). */
export async function buildHousingDailyReport(
  propertyId: number,
  date: string,
): Promise<HousingDailyReport> {
  const [prop] = await db
    .select({
      name: propertiesTable.name,
      displayName: propertiesTable.displayName,
    })
    .from(propertiesTable)
    .where(sql`${propertiesTable.id} = ${propertyId}`)
    .limit(1);

  const data = await withTenant(propertyId, async (tenantDb) => {
    // Check-ins today: assignments created today that are currently housed
    // (a transfer updates the existing row, so it is not double-counted here).
    const checkIns = rows(
      await tenantDb.execute(sql`
      SELECT a.bed_number, a.is_entire_room,
             p.profile_id AS code, p.first_name, p.last_name,
             p.first_name_ar, p.last_name_ar, p.department,
             r.room_number, b.name AS building_name
      FROM assignments a
      JOIN profiles p ON p.id = a.profile_id
      JOIN rooms r ON r.id = a.room_id
      LEFT JOIN buildings b ON b.id = r.building_id
      WHERE upper(a.status) IN ('ACTIVE','VACATION','OCCUPIED_VACATION')
        AND (a.created_at AT TIME ZONE ${REPORT_TIME_ZONE})::date = ${date}::date
      ORDER BY a.created_at ASC`),
    );

    // Room moves today, in this property only.
    const transfers = rows(
      await tenantDb.execute(roomMovesForDaySql(propertyId, date)),
    );

    // Real departures today (transfers keep their own TRANSFERRED history row,
    // excluded here so a move is not also counted as a check-out).
    const checkOuts = rows(
      await tenantDb.execute(sql`
      SELECT p.profile_id AS code, p.first_name, p.last_name,
             p.first_name_ar, p.last_name_ar, a.check_out_reason,
             r.room_number, b.name AS building_name
      FROM assignments a
      JOIN profiles p ON p.id = a.profile_id
      JOIN rooms r ON r.id = a.room_id
      LEFT JOIN buildings b ON b.id = r.building_id
      WHERE nullif(a.check_out_date, '') IS NOT NULL
        AND upper(a.status) NOT IN ('ACTIVE','TRANSFERRED','VACATION','OCCUPIED_VACATION')
        AND ${cairoDate(sql`a.check_out_date`)} = ${date}::date
      ORDER BY a.check_out_date ASC`),
    );

    // Everyone currently in-house, for the live policy check.
    const active = rows(
      await tenantDb.execute(sql`
      SELECT a.id, a.room_id, a.bed_number, a.is_entire_room,
             a.has_policy_exception, a.policy_approved_by,
             a.expected_check_out_date,
             p.id AS profile_id, p.profile_id AS code,
             p.first_name, p.last_name, p.first_name_ar, p.last_name_ar,
             p.level, p.gender, p.department, p.job_title,
             p.contract_end_date, p.vacation_notes AS profile_notes,
             r.room_number, r.capacity, r.gender AS room_gender,
             r.room_type, r.classification, r.notes AS room_notes,
             b.name AS building_name
      FROM assignments a
      JOIN profiles p ON p.id = a.profile_id
      JOIN rooms r ON r.id = a.room_id
      LEFT JOIN buildings b ON b.id = r.building_id
      WHERE upper(a.status) IN ('ACTIVE','VACATION','OCCUPIED_VACATION')`),
    );

    const [settings] = (await tenantDb
      .select()
      .from(settingsTable)
      .limit(1)) as any[];

    // No gate activity: housed residents with no gate scan for the number of
    // days set in policies (0 = off). A property that doesn't use the gate
    // flags nobody (see gate-absence.ts).
    const absenceDays = normalizeAbsenceDays(settings?.absenceAlertDays);
    let noGate: { days: number; total: number; list: any[] } | null = null;
    if (absenceDays > 0) {
      try {
        const cond = absentResidentConditionSql(absenceDays, date);
        const total = Number(
          rows(
            await tenantDb.execute(
              sql.raw(absentResidentsCountSql(absenceDays, date)),
            ),
          )[0]?.count ?? 0,
        );
        const list = total
          ? rows(
              await tenantDb.execute(
                sql.raw(`
              SELECT profiles.profile_id AS code,
                     profiles.first_name, profiles.last_name,
                     profiles.first_name_ar, profiles.last_name_ar,
                     rooms.room_number, buildings.name AS building_name,
                     ${LAST_GATE_SCAN_AT_SQL} AS last_scan_at,
                     ${LAST_GATE_DIRECTION_SQL} AS last_direction
              FROM assignments
              JOIN profiles ON profiles.id = assignments.profile_id
              LEFT JOIN rooms ON rooms.id = assignments.room_id
              LEFT JOIN buildings ON buildings.id = rooms.building_id
              WHERE assignments.status = 'ACTIVE' AND ${cond}
              ORDER BY last_scan_at ASC NULLS FIRST,
                       assignments.check_in_date ASC
              LIMIT ${NO_GATE_EMAIL_ROWS}`),
              ),
            )
          : [];
        noGate = { days: absenceDays, total, list };
      } catch (err) {
        // The rest of the report still goes out if this section fails.
        logger.warn(
          { err, propertyId },
          "housing report: no-gate section failed",
        );
      }
    }

    // Documents running out: ID cards, passports and contracts of current
    // residents that are expired or expire within the policies window.
    const docDays = normalizeDocumentAlertDays(
      settings?.documentExpiryAlertDays,
    );
    let documents: {
      days: number;
      total: number;
      expired: number;
      list: any[];
    } | null = null;
    if (docDays > 0) {
      try {
        const [count] = rows(
          await tenantDb.execute(sql.raw(dueDocumentsCountSql(docDays, date))),
        );
        const total = Number(count?.total ?? 0);
        const list = total
          ? rows(
              await tenantDb.execute(
                sql.raw(
                  dueDocumentsListSql(docDays, date, DOCUMENT_EMAIL_ROWS),
                ),
              ),
            )
          : [];
        documents = {
          days: docDays,
          total,
          expired: Number(count?.expired ?? 0),
          list,
        };
      } catch (err) {
        // The rest of the report still goes out if this section fails.
        logger.warn(
          { err, propertyId },
          "housing report: documents section failed",
        );
      }
    }

    return {
      checkIns,
      transfers,
      checkOuts,
      active,
      settings,
      noGate,
      documents,
    };
  });

  // Shared shapes for the policy engine (built once).
  const allAssignments = data.active.map((r: any) => ({
    id: r.id,
    roomId: r.room_id,
    status: "ACTIVE",
    profileId: r.profile_id,
  }));
  const allProfiles = data.active.map((r: any) => ({
    id: r.profile_id,
    profileId: r.code,
    firstName: r.first_name,
    lastName: r.last_name,
    level: r.level,
    gender: r.gender,
    department: r.department,
    jobTitle: r.job_title,
    contractEndDate: r.contract_end_date,
    notes: r.profile_notes,
  }));

  const OVERSTAY = {
    code: "OVERSTAY",
    messageAr: "تجاوز تاريخ المغادرة المتوقع ولا يزال مقيماً",
    messageEn: "Past expected check-out date and still in-house",
  };

  const violations: ViolationRow[] = [];
  for (const r of data.active) {
    const profile = {
      id: r.profile_id,
      profileId: r.code,
      firstName: r.first_name,
      lastName: r.last_name,
      level: r.level,
      gender: r.gender,
      department: r.department,
      jobTitle: r.job_title,
      contractEndDate: r.contract_end_date,
      notes: r.profile_notes,
    };
    const room = {
      id: r.room_id,
      capacity: r.capacity,
      gender: r.room_gender,
      classification: r.classification,
      roomType: r.room_type,
      notes: r.room_notes,
    };
    const { violations: found } = checkPolicyCompliance({
      profile,
      room,
      assignments: allAssignments,
      profiles: allProfiles,
      policySettings: data.settings ?? {},
      isEntireRoom: Boolean(r.is_entire_room),
    });
    const list = [...found];
    const exp = String(r.expected_check_out_date ?? "").slice(0, 10);
    if (exp && exp < date) list.push(OVERSTAY);
    if (list.length === 0) continue;
    violations.push({
      name: fullName(
        `${r.first_name_ar ?? ""} ${r.last_name_ar ?? ""}`,
        `${r.first_name ?? ""} ${r.last_name ?? ""}`,
      ),
      nameEn: fullName(`${r.first_name ?? ""} ${r.last_name ?? ""}`),
      code: r.code ?? "",
      room: r.room_number ?? "—",
      building: r.building_name ?? "",
      violations: list,
      approved: Boolean(r.has_policy_exception),
      approvedBy: r.policy_approved_by ?? null,
    });
  }
  // Unapproved breaches first, then by room.
  violations.sort(
    (a, b) =>
      Number(a.approved) - Number(b.approved) ||
      String(a.room).localeCompare(String(b.room), undefined, {
        numeric: true,
      }),
  );

  const toCheckIn = (r: any): MovementRow => ({
    name: fullName(
      `${r.first_name_ar ?? ""} ${r.last_name_ar ?? ""}`,
      `${r.first_name ?? ""} ${r.last_name ?? ""}`,
    ),
    nameEn: fullName(`${r.first_name ?? ""} ${r.last_name ?? ""}`),
    code: r.code ?? "",
    room: r.room_number ?? "—",
    building: r.building_name ?? "",
    detail: r.is_entire_room
      ? "غرفة كاملة / Entire room"
      : r.bed_number
        ? `سرير / Bed ${r.bed_number}`
        : "",
    by: "",
  });

  return {
    propertyName: prop?.displayName || prop?.name || `Property ${propertyId}`,
    date,
    checkIns: data.checkIns.map(toCheckIn),
    transfers: data.transfers.map((r: any) => ({
      name: fullName(r.resident_name, r.resident_name_en),
      nameEn: fullName(r.resident_name_en, r.resident_name),
      code: r.code ?? "",
      room: `${r.old_room_number ?? "?"} ← → ${r.new_room_number ?? "?"}`,
      building:
        r.new_building_name && r.new_building_name !== r.old_building_name
          ? `${r.old_building_name ?? ""} → ${r.new_building_name ?? ""}`
          : (r.new_building_name ?? r.old_building_name ?? ""),
      detail: r.move_reason ?? "",
      by: r.action_by_username ?? "",
    })),
    checkOuts: data.checkOuts.map((r: any) => ({
      name: fullName(
        `${r.first_name_ar ?? ""} ${r.last_name_ar ?? ""}`,
        `${r.first_name ?? ""} ${r.last_name ?? ""}`,
      ),
      nameEn: fullName(`${r.first_name ?? ""} ${r.last_name ?? ""}`),
      code: r.code ?? "",
      room: r.room_number ?? "—",
      building: r.building_name ?? "",
      detail: r.check_out_reason ?? "",
      by: "",
    })),
    violations,
    ...(data.noGate
      ? {
          noGate: {
            days: data.noGate.days,
            total: data.noGate.total,
            rows: data.noGate.list.map((r: any) => {
              const at = r.last_scan_at
                ? new Date(r.last_scan_at).toISOString()
                : null;
              return {
                name: fullName(
                  `${r.first_name_ar ?? ""} ${r.last_name_ar ?? ""}`.trim(),
                  `${r.first_name ?? ""} ${r.last_name ?? ""}`,
                ),
                nameEn: fullName(`${r.first_name ?? ""} ${r.last_name ?? ""}`),
                code: r.code ?? "",
                room: r.room_number ?? "—",
                building: r.building_name ?? "",
                lastScanAt: at,
                daysSinceScan: at ? daysSince(at) : null,
                direction: r.last_direction ?? null,
              };
            }),
          },
        }
      : {}),
    ...(data.documents
      ? {
          documents: {
            days: data.documents.days,
            total: data.documents.total,
            expired: data.documents.expired,
            rows: data.documents.list.map(
              (r: any): DocumentRow => ({
                name: fullName(
                  `${r.first_name_ar ?? ""} ${r.last_name_ar ?? ""}`.trim(),
                  `${r.first_name ?? ""} ${r.last_name ?? ""}`,
                ),
                nameEn: fullName(`${r.first_name ?? ""} ${r.last_name ?? ""}`),
                code: r.code ?? "",
                room: r.room_number ?? "—",
                building: r.building_name ?? "",
                kind: r.kind as DocumentKind,
                expiryDate: String(r.expiry_date ?? "").slice(0, 10),
                daysLeft: daysUntil(String(r.expiry_date ?? ""), date),
              }),
            ),
          },
        }
      : {}),
    summary: {
      checkIns: data.checkIns.length,
      transfers: data.transfers.length,
      checkOuts: data.checkOuts.length,
      occupied: data.active.length,
      violations: violations.length,
      unapprovedViolations: violations.filter((v) => !v.approved).length,
    },
  };
}

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// Static labels for the housing report, in both languages.
const HSG_T = {
  reportTitle: {
    ar: "تقرير عمليات السكن اليومي",
    en: "Daily Housing Operations Report",
  },
  checkedIn: { ar: "تسكين اليوم", en: "Checked in" },
  transfers: { ar: "نقل اليوم", en: "Transfers" },
  checkedOut: { ar: "مغادرة اليوم", en: "Checked out" },
  inHouse: { ar: "المقيمون حالياً", en: "Currently in-house" },
  violations: { ar: "مخالفات حالية", en: "Policy violations" },
  notApproved: { ar: "مخالفات بدون اعتماد", en: "Not approved" },
  name: { ar: "الاسم", en: "Name" },
  code: { ar: "الكود", en: "Code" },
  room: { ar: "الغرفة", en: "Room" },
  building: { ar: "المبنى", en: "Building" },
  by: { ar: "بواسطة", en: "By" },
  bed: { ar: "السرير", en: "Bed" },
  reason: { ar: "السبب", en: "Reason" },
  violation: { ar: "المخالفة", en: "Violation" },
  exception: { ar: "الاعتماد", en: "Exception" },
  checkedInToday: { ar: "تسكين اليوم", en: "Checked in today" },
  transfersToday: { ar: "عمليات النقل", en: "Room transfers today" },
  checkedOutToday: { ar: "المغادرة", en: "Checked out today" },
  currentViolations: {
    ar: "مخالفات سياسة السكن الحالية",
    en: "Current policy violations",
  },
  noCheckIns: { ar: "لا يوجد تسكين اليوم", en: "No check-ins today" },
  noTransfers: { ar: "لا يوجد نقل اليوم", en: "No transfers today" },
  noCheckOuts: { ar: "لا توجد مغادرة اليوم", en: "No check-outs today" },
  noViolations: {
    ar: "لا توجد مخالفات حالية 🎉",
    en: "No current violations 🎉",
  },
  noGate: { ar: "بلا مرور على البوابة", en: "No gate activity" },
  lastGateScan: { ar: "آخر مرور", en: "Last gate scan" },
  noGateEmpty: {
    ar: "كل المقيمين مروا على البوابة خلال المدة المحددة",
    en: "Every resident passed the gate within the set period",
  },
  neverScanned: {
    ar: "لم يمر منذ التسكين",
    en: "Not since check-in",
  },
  documentsDue: { ar: "مستندات تنتهي", en: "Documents due" },
  document: { ar: "المستند", en: "Document" },
  expiresOn: { ar: "تاريخ الانتهاء", en: "Expires" },
  dirIn: { ar: "دخول", en: "in" },
  dirOut: { ar: "خروج", en: "out" },
  approved: { ar: "معتمد", en: "Approved" },
  notApprovedVal: { ar: "بدون اعتماد", en: "Not approved" },
  footer: {
    ar: "المخالفات غير المعتمدة بالأحمر — تحتاج اعتماد استثناء أو تصحيح. Sunrise Staff Housing.",
    en: "Not-approved violations are shown in red — they need an approved exception or a fix. Sunrise Staff Housing.",
  },
} as const;

export function renderHousingDailyHtml(
  r: HousingDailyReport,
  lang: ReportLang = "en",
): string {
  const ar = lang === "ar";
  const tl = (k: keyof typeof HSG_T) => esc(HSG_T[k][lang]);
  const dir = ar ? "rtl" : "ltr";
  const [y, m, d] = r.date.split("-");
  const dmy = `${d}/${m}/${y}`;
  const nameOf = (x: MovementRow | ViolationRow) => (ar ? x.name : x.nameEn);
  const card = (
    label: keyof typeof HSG_T,
    value: string | number,
    color = "#0F2A44",
  ) =>
    `<td style="padding:10px 14px;border:1px solid #e5e7eb;border-radius:8px;text-align:center;background:#fff">
       <div style="font-size:22px;font-weight:bold;color:${color}">${esc(value)}</div>
       <div style="font-size:12px;color:#6b7280">${tl(label)}</div></td>`;
  const th = (t: string) =>
    `<th style="padding:6px 8px;text-align:start;background:#f9fafb">${t}</th>`;
  const td = (t: unknown) =>
    `<td style="padding:5px 8px;border-bottom:1px solid #eee">${esc(t)}</td>`;

  const moveTable = (
    list: MovementRow[],
    detail: keyof typeof HSG_T,
    showBy: boolean,
    empty: keyof typeof HSG_T,
  ) =>
    `<table style="border-collapse:collapse;font-size:12px;width:100%;margin-bottom:8px">
      <tr>${th(tl("name"))}${th(tl("code"))}${th(tl("room"))}${th(tl("building"))}${th(tl(detail))}${showBy ? th(tl("by")) : ""}</tr>
      ${
        list.length
          ? list
              .map(
                (x) =>
                  `<tr>${td(nameOf(x))}${td(x.code)}${td(x.room)}${td(x.building)}${td(x.detail || "—")}${showBy ? td(x.by || "—") : ""}</tr>`,
              )
              .join("")
          : `<tr><td colspan="${showBy ? 6 : 5}" style="padding:10px;color:#6b7280">${tl(empty)}</td></tr>`
      }
    </table>`;

  const violRows = r.violations.length
    ? r.violations
        .map(
          (v) => `<tr style="${v.approved ? "" : "background:#fef2f2"}">
        ${td(nameOf(v))}${td(v.code)}${td(v.room)}${td(v.building)}
        <td style="padding:5px 8px;border-bottom:1px solid #eee">${v.violations.map((x) => esc(ar ? x.messageAr : x.messageEn)).join("<br/>")}</td>
        <td style="padding:5px 8px;border-bottom:1px solid #eee">${
          v.approved
            ? `<span style="color:#059669">${tl("approved")}${v.approvedBy ? ` — ${esc(v.approvedBy)}` : ""}</span>`
            : `<b style="color:#dc2626">${tl("notApprovedVal")}</b>`
        }</td></tr>`,
        )
        .join("")
    : `<tr><td colspan="6" style="padding:10px;color:#6b7280">${tl("noViolations")}</td></tr>`;

  const ng = r.noGate;
  const ngWhen = (x: NoGateRow) => {
    if (x.daysSinceScan === null) return HSG_T.neverScanned[lang];
    const dirTxt =
      x.direction === "OUT"
        ? HSG_T.dirOut[lang]
        : x.direction === "IN"
          ? HSG_T.dirIn[lang]
          : "";
    const ago = ar
      ? `منذ ${x.daysSinceScan} يوم`
      : `${x.daysSinceScan} days ago`;
    return dirTxt ? `${ago} (${dirTxt})` : ago;
  };
  const noGateSection = ng
    ? `<h3 style="font-size:14px;margin:18px 0 6px">🚪 ${esc(
        ar
          ? `مقيمون لم يمروا على البوابة منذ ${ng.days} يوم أو أكثر (${ng.total})`
          : `Residents with no gate scan for ${ng.days}+ days (${ng.total})`,
      )}</h3>
      <table style="border-collapse:collapse;font-size:12px;width:100%;margin-bottom:4px">
        <tr>${th(tl("name"))}${th(tl("code"))}${th(tl("room"))}${th(tl("building"))}${th(tl("lastGateScan"))}</tr>
        ${
          ng.rows.length
            ? ng.rows
                .map(
                  (x) =>
                    `<tr>${td(ar ? x.name : x.nameEn)}${td(x.code)}${td(x.room)}${td(x.building)}${td(ngWhen(x))}</tr>`,
                )
                .join("")
            : `<tr><td colspan="5" style="padding:10px;color:#6b7280">${tl("noGateEmpty")}</td></tr>`
        }
      </table>
      <p style="font-size:11px;color:#6b7280;margin:0 0 8px">${esc(
        ar
          ? `قد تكون أسرّة هؤلاء شاغرة فعلياً: يُرجى التأكد وتسجيل الخروج أو الإجازة.${ng.total > ng.rows.length ? ` يظهر أول ${ng.rows.length} فقط، والقائمة كاملة في شاشة المقيمين.` : ""}`
          : `These beds may really be free: please check and record a check-out or vacation.${ng.total > ng.rows.length ? ` Showing the first ${ng.rows.length}; the full list is on the in-house page.` : ""}`,
      )}</p>`
    : "";

  const docs = r.documents;
  const docWhen = (x: DocumentRow) => {
    const [yy, mm, dd] = x.expiryDate.split("-");
    const on = `${dd}/${mm}/${yy}`;
    if (x.daysLeft < 0)
      return ar
        ? `${on} (منتهي منذ ${-x.daysLeft} يوم)`
        : `${on} (expired ${-x.daysLeft} days ago)`;
    return ar
      ? `${on} (باقي ${x.daysLeft} يوم)`
      : `${on} (${x.daysLeft} days left)`;
  };
  const documentsSection =
    docs && docs.total > 0
      ? `<h3 style="font-size:14px;margin:18px 0 6px">🪪 ${esc(
          ar
            ? `مستندات منتهية أو تنتهي خلال ${docs.days} يوم (${docs.total}، منها ${docs.expired} منتهي)`
            : `Documents expired or expiring within ${docs.days} days (${docs.total}, ${docs.expired} expired)`,
        )}</h3>
      <table style="border-collapse:collapse;font-size:12px;width:100%;margin-bottom:4px">
        <tr>${th(tl("name"))}${th(tl("code"))}${th(tl("room"))}${th(tl("building"))}${th(tl("document"))}${th(tl("expiresOn"))}</tr>
        ${docs.rows
          .map(
            (x) =>
              `<tr style="${x.daysLeft < 0 ? "background:#fef2f2" : ""}">${td(ar ? x.name : x.nameEn)}${td(x.code)}${td(x.room)}${td(x.building)}${td(DOCUMENT_LABELS[x.kind]?.[lang] ?? x.kind)}${td(docWhen(x))}</tr>`,
          )
          .join("")}
      </table>
      <p style="font-size:11px;color:#6b7280;margin:0 0 8px">${esc(
        ar
          ? `يُرجى متابعة التجديد مع الموظفين.${docs.total > docs.rows.length ? ` يظهر أول ${docs.rows.length} فقط، والقائمة كاملة في التقارير ← انتهاء المستندات.` : ""}`
          : `Please follow up renewals with the staff.${docs.total > docs.rows.length ? ` Showing the first ${docs.rows.length}; the full list is in Reports → Expiring Documents.` : ""}`,
      )}</p>`
      : "";

  return `<!doctype html><html dir="${dir}"><body style="margin:0;background:#f3f4f6;font-family:Tahoma,Arial,sans-serif;color:#111827;direction:${dir}">
  <div style="max-width:1100px;margin:0 auto;padding:20px">
    <div style="background:#0F2A44;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0">
      <div style="font-size:18px;font-weight:bold">${tl("reportTitle")}</div>
      <div style="font-size:14px;margin-top:4px">${esc(r.propertyName)} · ${dmy}</div>
    </div>
    <div style="background:#fff;padding:16px 20px;border-radius:0 0 10px 10px">
      <table style="border-collapse:separate;border-spacing:8px;width:100%"><tr>
        ${card("checkedIn", r.summary.checkIns, "#059669")}
        ${card("transfers", r.summary.transfers)}
        ${card("checkedOut", r.summary.checkOuts, "#d97706")}
        ${card("inHouse", r.summary.occupied)}
        ${card("violations", r.summary.violations, r.summary.violations ? "#dc2626" : "#059669")}
        ${card("notApproved", r.summary.unapprovedViolations, r.summary.unapprovedViolations ? "#dc2626" : "#059669")}
        ${ng ? card("noGate", ng.total, ng.total ? "#ea580c" : "#059669") : ""}
        ${docs ? card("documentsDue", docs.total, docs.expired ? "#dc2626" : docs.total ? "#ea580c" : "#059669") : ""}
      </tr></table>

      <h3 style="font-size:14px;margin:18px 0 6px">🟢 ${tl("checkedInToday")}</h3>
      ${moveTable(r.checkIns, "bed", false, "noCheckIns")}

      <h3 style="font-size:14px;margin:18px 0 6px">🔄 ${tl("transfersToday")}</h3>
      ${moveTable(r.transfers, "reason", true, "noTransfers")}

      <h3 style="font-size:14px;margin:18px 0 6px">🟠 ${tl("checkedOutToday")}</h3>
      ${moveTable(r.checkOuts, "reason", false, "noCheckOuts")}

      <h3 style="font-size:14px;margin:18px 0 6px">⚠ ${tl("currentViolations")}</h3>
      <table style="border-collapse:collapse;font-size:12px;width:100%">
        <tr>${th(tl("name"))}${th(tl("code"))}${th(tl("room"))}${th(tl("building"))}${th(tl("violation"))}${th(tl("exception"))}</tr>
        ${violRows}
      </table>
      ${noGateSection}
      ${documentsSection}
      <p style="font-size:11px;color:#9ca3af;margin-top:16px">${tl("footer")}</p>
    </div>
  </div></body></html>`;
}

export function renderHousingDailyCsv(
  r: HousingDailyReport,
  lang: ReportLang = "en",
): string {
  const ar = lang === "ar";
  const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const C = {
    type: ar ? "النوع" : "Type",
    name: HSG_T.name[lang],
    code: HSG_T.code[lang],
    room: HSG_T.room[lang],
    building: HSG_T.building[lang],
    detail: ar ? "التفاصيل" : "Detail",
    byApproval: ar ? "بواسطة / الاعتماد" : "By / Approval",
    checkIn: ar ? "تسكين" : "Check-in",
    transfer: ar ? "نقل" : "Transfer",
    checkOut: ar ? "مغادرة" : "Check-out",
    violation: HSG_T.violation[lang],
    approved: HSG_T.approved[lang],
    notApproved: ar ? "بدون اعتماد" : "NOT APPROVED",
    byWord: ar ? "بواسطة" : "by",
    noGate: HSG_T.noGate[lang],
    document: HSG_T.documentsDue[lang],
  };
  const header = [
    C.type,
    C.name,
    C.code,
    C.room,
    C.building,
    C.detail,
    C.byApproval,
  ];
  const nm = (x: MovementRow | ViolationRow | NoGateRow | DocumentRow) =>
    ar ? x.name : x.nameEn;
  const lines: string[] = [];
  for (const x of r.checkIns)
    lines.push(
      [C.checkIn, nm(x), x.code, x.room, x.building, x.detail, ""]
        .map(cell)
        .join(","),
    );
  for (const x of r.transfers)
    lines.push(
      [C.transfer, nm(x), x.code, x.room, x.building, x.detail, x.by]
        .map(cell)
        .join(","),
    );
  for (const x of r.checkOuts)
    lines.push(
      [C.checkOut, nm(x), x.code, x.room, x.building, x.detail, ""]
        .map(cell)
        .join(","),
    );
  for (const v of r.violations)
    lines.push(
      [
        C.violation,
        nm(v),
        v.code,
        v.room,
        v.building,
        v.violations.map((x) => (ar ? x.messageAr : x.messageEn)).join("; "),
        v.approved
          ? `${C.approved}${v.approvedBy ? ` ${C.byWord} ${v.approvedBy}` : ""}`
          : C.notApproved,
      ]
        .map(cell)
        .join(","),
    );
  for (const x of r.noGate?.rows ?? [])
    lines.push(
      [
        C.noGate,
        nm(x),
        x.code,
        x.room,
        x.building,
        x.lastScanAt
          ? `${hotelDay(x.lastScanAt)}${x.direction ? ` ${x.direction}` : ""}`
          : HSG_T.neverScanned[lang],
        "",
      ]
        .map(cell)
        .join(","),
    );
  for (const x of r.documents?.rows ?? [])
    lines.push(
      [
        C.document,
        nm(x),
        x.code,
        x.room,
        x.building,
        `${DOCUMENT_LABELS[x.kind]?.[lang] ?? x.kind} ${x.expiryDate}`,
        "",
      ]
        .map(cell)
        .join(","),
    );
  // BOM so Excel reads the Arabic as UTF-8.
  return "﻿" + [header.map(cell).join(","), ...lines].join("\r\n");
}

/** Build and email the housing report for one property. */
export async function sendHousingDailyReport(
  propertyId: number,
  date: string,
  recipientsOverride?: string[],
  langOverride?: ReportLang,
): Promise<{
  sent: boolean;
  recipients: string[];
  reason?: string;
  error?: string;
  violations: number;
}> {
  const settings = await withTenant(propertyId, async (tenantDb) => {
    const [s] = await tenantDb.select().from(settingsTable).limit(1);
    return s as any;
  });
  const lang = langOverride ?? reportLang(settings?.housingReportLang);
  const recipients =
    recipientsOverride ?? parseRecipients(settings?.housingReportEmails);
  const report = await buildHousingDailyReport(propertyId, date);
  if (recipients.length === 0) {
    return {
      sent: false,
      recipients,
      reason: "No recipients",
      violations: report.violations.length,
    };
  }
  const smtp = {
    smtpHost: settings?.smtpHost,
    smtpPort: settings?.smtpPort,
    smtpSecure: settings?.smtpSecure,
    smtpUser: settings?.smtpUser,
    smtpPass: settings?.smtpPass,
    smtpFrom: settings?.smtpFrom,
  };
  if (!isSmtpConfigured(smtp)) {
    return {
      sent: false,
      recipients,
      reason: "SMTP not configured",
      violations: report.violations.length,
    };
  }
  const [y, m, d] = date.split("-");
  try {
    // Retry transient SMTP failures (each attempt is timeout-bounded) so a
    // single network blip does not drop that day's report.
    await sendMailWithRetry(
      await createTransporter(smtp),
      {
        from:
          smtp.smtpFrom ||
          process.env.SMTP_FROM ||
          `"SUNRISE Housing" <${smtp.smtpUser || process.env.SMTP_USER || "noreply@sunrise-resorts.com"}>`,
        to: recipients.join(", "),
        subject:
          lang === "ar"
            ? `تقرير عمليات السكن ${d}-${m}-${y} — ${report.propertyName}`
            : `Housing Daily ${d}-${m}-${y} — ${report.propertyName}`,
        html: renderHousingDailyHtml(report, lang),
        attachments: [
          {
            filename: `Housing_Daily_${d}-${m}-${y}.csv`,
            content: renderHousingDailyCsv(report, lang),
            contentType: "text/csv; charset=utf-8",
          },
        ],
      },
      { label: `housing-daily p${propertyId} ${date}` },
    );
  } catch (err: any) {
    return {
      sent: false,
      recipients,
      reason: "SMTP send failed",
      error: describeSmtpError(err),
      violations: report.violations.length,
    };
  }
  return { sent: true, recipients, violations: report.violations.length };
}

/**
 * Checked every few minutes (Cairo): each property that enabled the report and
 * has reached its configured send time, and hasn't been sent today, gets it.
 */
export function initHousingReportCron(): void {
  cron.schedule(
    "*/5 * * * *",
    async () => {
      const now = new Date();
      const today = cairoToday(now);
      const props = await db
        .select({ id: propertiesTable.id })
        .from(propertiesTable);
      for (const p of props) {
        try {
          const s: any = await withTenant(p.id, async (tenantDb) => {
            const [row] = await tenantDb.select().from(settingsTable).limit(1);
            return row;
          });
          if (!s?.housingReportEnabled) continue;
          if (
            !reportDueNow(
              {
                hour: s.housingReportHour ?? 21,
                minute: s.housingReportMinute ?? 30,
                lastSent: s.housingReportLastSent,
              },
              now,
            )
          )
            continue;
          // Stamp first so a slow send can't double-fire on the next tick.
          await withTenant(p.id, (tenantDb) =>
            tenantDb
              .update(settingsTable)
              .set({ housingReportLastSent: today } as any),
          );
          const r = await sendHousingDailyReport(p.id, today);
          logger.info(
            { propertyId: p.id, date: today, sent: r.sent, reason: r.reason },
            "housing daily report",
          );
        } catch (err: any) {
          logger.error(
            { propertyId: p.id, err: err?.message },
            "housing daily report failed",
          );
        }
      }
    },
    { timezone: REPORT_TIME_ZONE },
  );
  logger.info("Housing daily report dispatcher active (checks every 5 min)");
}
