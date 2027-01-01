/**
 * Format rules for fields people type by hand: phone numbers, national IDs,
 * emails, names and date ranges. The generated `@workspace/api-zod` schemas
 * only check types, so routes call these after parsing.
 *
 * The rules are deliberately lenient so real data (foreign staff, passports,
 * international numbers) still passes: they reject values that plainly belong
 * in another field, such as letters in a phone or digits in a name.
 *
 * On edit, pass the stored record as `previous`: a field whose value did not
 * change is not checked, so records saved before these rules can still be
 * edited.
 *
 * The admin app (artifacts/housing/src/lib/field-rules.ts) and the portal
 * (artifacts/employee-portal/src/lib/field-rules.ts) mirror these rules.
 */
import type { Response } from "express";
import { toDay } from "../lib/date-range.js";
import { hotelDay } from "@workspace/dates";

export interface FieldIssue {
  field: string;
  ar: string;
  en: string;
}

export type FieldKind =
  | "phone"
  | "nationalId"
  | "email"
  | "name"
  | "nameAr"
  | "nameEn"
  | "code";

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits to 0-9. */
export function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const ARABIC_LETTER = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefc]/;
const LATIN_LETTER = /[A-Za-z]/;
const ANY_DIGIT = /[0-9\u0660-\u0669\u06f0-\u06f9]/;

/** True when the nationality text names Egypt. */
export function isEgyptian(nationality: unknown): boolean {
  if (typeof nationality !== "string") return false;
  return /egypt|مصر/i.test(nationality);
}

/** A 14-digit Egyptian national ID with a readable birth date. */
export function isValidEgyptianNationalId(id: string): boolean {
  const m = /^([23])(\d{2})(\d{2})(\d{2})\d{7}$/.exec(id);
  if (!m) return false;
  const year = (m[1] === "2" ? 1900 : 2000) + Number(m[2]);
  const month = Number(m[3]);
  const day = Number(m[4]);
  if (month < 1 || month > 12 || day < 1) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= lastDay;
}

export function phoneIssue(raw: string): Omit<FieldIssue, "field"> | null {
  const v = normalizeDigits(raw).trim();
  if (!v) return null;
  if (!/^\+?[\d\s\-().]+$/.test(v))
    return {
      ar: "رقم الهاتف لازم يكون أرقام بس (مسموح + ومسافات وشرطة)",
      en: "Phone number may only contain digits, +, spaces and dashes",
    };
  const digits = v.replace(/\D/g, "").length;
  if (digits < 7 || digits > 15)
    return {
      ar: "رقم الهاتف لازم يكون من 7 لـ 15 رقم",
      en: "Phone number must have 7 to 15 digits",
    };
  return null;
}

export function nationalIdIssue(
  raw: string,
  nationality?: unknown,
): Omit<FieldIssue, "field"> | null {
  const v = normalizeDigits(raw).replace(/\s+/g, "");
  if (!v) return null;
  if (!/^[A-Za-z0-9-]{5,20}$/.test(v) || !/\d/.test(v))
    return {
      ar: "رقم الهوية/الجواز لازم يكون أرقام (أو حروف إنجليزي وأرقام للجواز)، من 5 لـ 20 خانة",
      en: "ID / passport number must be 5-20 digits (or English letters and digits for a passport)",
    };
  if (/^\d+$/.test(v) && (v.length === 14 || isEgyptian(nationality))) {
    if (!isValidEgyptianNationalId(v))
      return {
        ar: "الرقم القومي المصري لازم يكون 14 رقم صحيح (يبدأ بـ 2 أو 3 وفيه تاريخ ميلاد سليم)",
        en: "Egyptian national ID must be 14 valid digits (starting with 2 or 3, with a real birth date)",
      };
  }
  return null;
}

export function emailIssue(raw: string): Omit<FieldIssue, "field"> | null {
  const v = raw.trim();
  if (!v) return null;
  if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v))
    return {
      ar: "البريد الإلكتروني مش مكتوب صح (مثال: name@example.com)",
      en: "Email address is not valid (e.g. name@example.com)",
    };
  return null;
}

export function nameIssue(
  raw: string,
  script: "any" | "ar" | "en" = "any",
): Omit<FieldIssue, "field"> | null {
  const v = raw.trim();
  if (!v) return null;
  if (v.length > 100)
    return {
      ar: "الاسم أطول من 100 حرف",
      en: "Name is longer than 100 characters",
    };
  if (ANY_DIGIT.test(v))
    return {
      ar: "الاسم مينفعش يكون فيه أرقام",
      en: "Name cannot contain digits",
    };
  if (/[@#$%^&*_=+<>{}[\]\\|~`!?;:"/]/.test(v))
    return {
      ar: "الاسم فيه رموز مش مسموحة",
      en: "Name contains characters that are not allowed",
    };
  if (script === "ar" && LATIN_LETTER.test(v))
    return {
      ar: "خانة الاسم العربي مينفعش يكون فيها حروف إنجليزي",
      en: "The Arabic name field cannot contain English letters",
    };
  if (script === "en" && ARABIC_LETTER.test(v))
    return {
      ar: "خانة الاسم الإنجليزي مينفعش يكون فيها حروف عربي",
      en: "The English name field cannot contain Arabic letters",
    };
  return null;
}

/** Employee / clock / HR codes: letters, digits, - _ / . with no spaces. */
export function codeIssue(raw: string): Omit<FieldIssue, "field"> | null {
  const v = normalizeDigits(raw).trim();
  if (!v) return null;
  if (!/^[A-Za-z0-9\-_/.]{1,30}$/.test(v))
    return {
      ar: "الكود لازم يكون حروف إنجليزي وأرقام بس من غير مسافات (لحد 30 خانة)",
      en: "Code may only contain English letters, digits, - _ / . with no spaces (max 30)",
    };
  return null;
}

const LABELS: Record<string, { ar: string; en: string }> = {
  phone: { ar: "رقم الهاتف", en: "Phone" },
  guestPhone: { ar: "رقم الهاتف", en: "Phone" },
  nationalId: { ar: "رقم الهوية", en: "National ID" },
  guestIdCardNumber: { ar: "رقم الهوية", en: "ID number" },
  idNumber: { ar: "رقم الهوية", en: "ID number" },
  email: { ar: "البريد الإلكتروني", en: "Email" },
  profileId: { ar: "كود الموظف", en: "Employee code" },
  clockNumber: { ar: "رقم الساعة", en: "Clock number" },
};

function checkOne(kind: FieldKind, value: string, nationality?: unknown) {
  switch (kind) {
    case "phone":
      return phoneIssue(value);
    case "nationalId":
      return nationalIdIssue(value, nationality);
    case "email":
      return emailIssue(value);
    case "name":
      return nameIssue(value, "any");
    case "nameAr":
      return nameIssue(value, "ar");
    case "nameEn":
      return nameIssue(value, "en");
    case "code":
      return codeIssue(value);
  }
}

function same(a: unknown, b: unknown): boolean {
  const norm = (x: unknown) =>
    x === null || x === undefined ? "" : String(x).trim();
  return norm(a) === norm(b);
}

/**
 * The first field in `data` that breaks its rule, or null. Fields that are
 * missing, empty or unchanged from `previous` are skipped.
 */
export function firstFieldIssue(
  data: Record<string, unknown> | null | undefined,
  spec: Record<string, FieldKind>,
  opts: {
    nationality?: unknown;
    previous?: Record<string, unknown> | null;
  } = {},
): FieldIssue | null {
  if (!data) return null;
  for (const [field, kind] of Object.entries(spec)) {
    const value = data[field];
    if (value === null || value === undefined) continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const s = String(value);
    // Empty or a dash placeholder ("—") means "no value".
    if (!s.trim() || /^[-\u2013\u2014]+$/.test(s.trim())) continue;
    if (opts.previous && same(opts.previous[field], value)) continue;
    const issue = checkOne(kind, s, opts.nationality);
    if (issue) {
      const label = LABELS[field];
      return {
        field,
        ar:
          label && !issue.ar.includes(label.ar)
            ? `${label.ar}: ${issue.ar}`
            : issue.ar,
        en:
          label && !issue.en.startsWith(label.en)
            ? `${label.en}: ${issue.en}`
            : issue.en,
      };
    }
  }
  return null;
}

/** Normalizes Arabic-Indic digits in the given string fields, in place. */
export function normalizeDigitFields(
  data: Record<string, unknown> | null | undefined,
  fields: string[],
): void {
  if (!data) return;
  for (const f of fields) {
    const v = data[f];
    if (typeof v === "string") data[f] = normalizeDigits(v).trim();
  }
}

/** Null, undefined, "" or a dash placeholder ("—"). */
function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  const s = String(v).trim();
  return !s || /^[-\u2013\u2014]+$/.test(s);
}

function realDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * "YYYY-MM-DD" for a typed date: YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY or a full
 * ISO timestamp. Returns "invalid" for a day that does not exist (31/02/2025),
 * and null when the text isn't any of these formats.
 */
export function parseDay(value: unknown): string | "invalid" | null {
  const s = normalizeDigits(String(value ?? "")).trim();
  // A full timestamp belongs to the day it falls on at the hotels.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s))
    return hotelDay(s) ?? "invalid";
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T ])/.exec(s);
  if (m) return realDay(+m[1], +m[2], +m[3]) ?? "invalid";
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return realDay(+m[3], +m[2], +m[1]) ?? "invalid";
  return toDay(s);
}

/** A date range issue: end before start, or a date that isn't a date. */
export function dateRangeIssue(
  start: unknown,
  end: unknown,
  field = "endDate",
): FieldIssue | null {
  const s = isBlank(start) ? null : parseDay(start);
  const e = isBlank(end) ? null : parseDay(end);
  if (s === "invalid")
    return {
      field,
      ar: "تاريخ البداية مش صحيح",
      en: "Start date is not a valid date",
    };
  if (e === "invalid")
    return {
      field,
      ar: "تاريخ النهاية مش صحيح",
      en: "End date is not a valid date",
    };
  if (s && e && e < s)
    return {
      field,
      ar: "تاريخ النهاية مينفعش يكون قبل تاريخ البداية",
      en: "End date cannot be before the start date",
    };
  return null;
}

/** Today's "YYYY-MM-DD" in Cairo, where the hotels are. */
export function cairoToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Birth date: a real date, not in the future, and less than 100 years ago. */
export function birthDateIssue(
  value: unknown,
  field = "dateOfBirth",
): FieldIssue | null {
  if (isBlank(value)) return null;
  const d = parseDay(value);
  if (!d) return null; // a format this check can't read is left to the route
  if (d === "invalid")
    return {
      field,
      ar: "تاريخ الميلاد مش صحيح",
      en: "Date of birth is not a valid date",
    };
  const today = cairoToday();
  const minYear = Number(today.slice(0, 4)) - 100;
  if (d > today || Number(d.slice(0, 4)) < minYear)
    return {
      field,
      ar: "تاريخ الميلاد مينفعش يكون في المستقبل أو من أكتر من 100 سنة",
      en: "Date of birth cannot be in the future or more than 100 years ago",
    };
  return null;
}

/** Sends a field issue as a bilingual HTTP 400, in the same shape as other route errors. */
export function sendFieldIssue(res: Response, issue: FieldIssue): void {
  const text = `${issue.ar} (${issue.en})`;
  res.status(400).json({
    success: false,
    error: text,
    message: text,
    messageAr: issue.ar,
    messageEn: issue.en,
    code: "INVALID_FIELD",
    field: issue.field,
  });
}

/**
 * A whole number between min and max. Empty values pass (required fields are
 * checked by the schema).
 */
export function intRangeIssue(
  value: unknown,
  min: number,
  max: number,
  field: string,
  label: { ar: string; en: string },
): FieldIssue | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(normalizeDigits(String(value)));
  if (!Number.isInteger(n) || n < min || n > max)
    return {
      field,
      ar: `${label.ar} لازم يكون رقم صحيح من ${min} لـ ${max}`,
      en: `${label.en} must be a whole number from ${min} to ${max}`,
    };
  return null;
}

/** Room / floor numbers: letters, digits, spaces, - and /, up to 20. */
export function roomNumberIssue(
  value: unknown,
  field: string,
  label: { ar: string; en: string },
): FieldIssue | null {
  if (value === null || value === undefined) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (v.length > 20 || !/^[\p{L}\p{N}\s\-/.]+$/u.test(v))
    return {
      field,
      ar: `${label.ar} لازم يكون حروف وأرقام بس (مسموح - و /) ولحد 20 خانة`,
      en: `${label.en} may only contain letters, digits, - and / (max 20)`,
    };
  return null;
}

/** A date that is readable and not before today (Cairo time). */
export function notPastDayIssue(
  value: unknown,
  field: string,
): FieldIssue | null {
  if (isBlank(value)) return null;
  const d = parseDay(value);
  if (!d || d === "invalid")
    return { field, ar: "التاريخ مش صحيح", en: "The date is not valid" };
  if (d < cairoToday())
    return {
      field,
      ar: "مينفعش تختار تاريخ فات",
      en: "The date cannot be in the past",
    };
  return null;
}
