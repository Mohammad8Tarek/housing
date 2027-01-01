/**
 * Format checks for fields people type by hand (portal copy of the admin
 * app's src/lib/field-rules.ts). Mirrors the API rules in
 * artifacts/api-server/src/validation/field-rules.ts so a form shows the
 * same message inline that the server would return.
 *
 * Each check returns null when the value is fine (or empty — required
 * fields are checked by the form), or a message in the current language.
 *
 * On edit forms, only check a field when its value changed, so records
 * saved before these rules can still be edited: `changed(initial, value)`.
 */
import { hotelDay } from "@workspace/dates";

export type Lang = "ar" | "en" | boolean;

const isAr = (lang: Lang) => lang === true || lang === "ar";
const msg = (lang: Lang, ar: string, en: string) => (isAr(lang) ? ar : en);

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits to 0-9. */
export function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const ARABIC_LETTER = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefc]/;
const LATIN_LETTER = /[A-Za-z]/;
const ANY_DIGIT = /[0-9\u0660-\u0669\u06f0-\u06f9]/;

const blank = (v: unknown) => {
  if (v === null || v === undefined) return true;
  const s = String(v).trim();
  return !s || /^[-\u2013\u2014]+$/.test(s);
};

/** True when the value differs from the stored one (both trimmed). */
export function changed(initial: unknown, value: unknown): boolean {
  const n = (x: unknown) =>
    x === null || x === undefined ? "" : String(x).trim();
  return n(initial) !== n(value);
}

export function isEgyptian(nationality: unknown): boolean {
  return typeof nationality === "string" && /egypt|مصر/i.test(nationality);
}

function isValidEgyptianNationalId(id: string): boolean {
  const m = /^([23])(\d{2})(\d{2})(\d{2})\d{7}$/.exec(id);
  if (!m) return false;
  const year = (m[1] === "2" ? 1900 : 2000) + Number(m[2]);
  const month = Number(m[3]);
  const day = Number(m[4]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function phoneError(value: unknown, lang: Lang): string | null {
  if (blank(value)) return null;
  const v = normalizeDigits(String(value)).trim();
  if (!/^\+?[\d\s\-().]+$/.test(v))
    return msg(
      lang,
      "رقم الهاتف لازم يكون أرقام بس (مسموح + ومسافات وشرطة)",
      "Phone number may only contain digits, +, spaces and dashes",
    );
  const digits = v.replace(/\D/g, "").length;
  if (digits < 7 || digits > 15)
    return msg(
      lang,
      "رقم الهاتف لازم يكون من 7 لـ 15 رقم",
      "Phone number must have 7 to 15 digits",
    );
  return null;
}

export function nationalIdError(
  value: unknown,
  lang: Lang,
  nationality?: unknown,
): string | null {
  if (blank(value)) return null;
  const v = normalizeDigits(String(value)).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9-]{5,20}$/.test(v) || !/\d/.test(v))
    return msg(
      lang,
      "رقم الهوية/الجواز لازم يكون أرقام (أو حروف إنجليزي وأرقام للجواز)، من 5 لـ 20 خانة",
      "ID / passport number must be 5-20 digits (or English letters and digits for a passport)",
    );
  if (/^\d+$/.test(v) && (v.length === 14 || isEgyptian(nationality))) {
    if (!isValidEgyptianNationalId(v))
      return msg(
        lang,
        "الرقم القومي المصري لازم يكون 14 رقم صحيح (يبدأ بـ 2 أو 3 وفيه تاريخ ميلاد سليم)",
        "Egyptian national ID must be 14 valid digits (starting with 2 or 3, with a real birth date)",
      );
  }
  return null;
}

export function emailError(value: unknown, lang: Lang): string | null {
  if (blank(value)) return null;
  const v = String(value).trim();
  if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v))
    return msg(
      lang,
      "البريد الإلكتروني مش مكتوب صح (مثال: name@example.com)",
      "Email address is not valid (e.g. name@example.com)",
    );
  return null;
}

export function nameError(
  value: unknown,
  lang: Lang,
  script: "any" | "ar" | "en" = "any",
): string | null {
  if (blank(value)) return null;
  const v = String(value).trim();
  if (v.length > 100)
    return msg(
      lang,
      "الاسم أطول من 100 حرف",
      "Name is longer than 100 characters",
    );
  if (ANY_DIGIT.test(v))
    return msg(
      lang,
      "الاسم مينفعش يكون فيه أرقام",
      "Name cannot contain digits",
    );
  if (/[@#$%^&*_=+<>{}[\]\\|~`!?;:"/]/.test(v))
    return msg(
      lang,
      "الاسم فيه رموز مش مسموحة",
      "Name contains characters that are not allowed",
    );
  if (script === "ar" && LATIN_LETTER.test(v))
    return msg(
      lang,
      "خانة الاسم العربي مينفعش يكون فيها حروف إنجليزي",
      "The Arabic name field cannot contain English letters",
    );
  if (script === "en" && ARABIC_LETTER.test(v))
    return msg(
      lang,
      "خانة الاسم الإنجليزي مينفعش يكون فيها حروف عربي",
      "The English name field cannot contain Arabic letters",
    );
  return null;
}

/** Employee / clock / HR codes: letters, digits, - _ / . and no spaces. */
export function codeError(value: unknown, lang: Lang): string | null {
  if (blank(value)) return null;
  const v = normalizeDigits(String(value)).trim();
  if (!/^[A-Za-z0-9\-_/.]{1,30}$/.test(v))
    return msg(
      lang,
      "الكود لازم يكون حروف إنجليزي وأرقام بس من غير مسافات (لحد 30 خانة)",
      "Code may only contain English letters, digits, - _ / . with no spaces (max 30)",
    );
  return null;
}

/** Room / floor numbers: letters, digits, spaces, - and /, up to 20. */
export function roomNumberError(value: unknown, lang: Lang): string | null {
  if (blank(value)) return null;
  const v = String(value).trim();
  if (v.length > 20 || !/^[\p{L}\p{N}\s\-/.]+$/u.test(v))
    return msg(
      lang,
      "لازم يكون حروف وأرقام بس (مسموح - و /) ولحد 20 خانة",
      "May only contain letters, digits, - and / (max 20)",
    );
  return null;
}

/** A whole number from min to max. */
export function intRangeError(
  value: unknown,
  min: number,
  max: number,
  lang: Lang,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(normalizeDigits(String(value)));
  if (!Number.isInteger(n) || n < min || n > max)
    return msg(
      lang,
      `لازم يكون رقم صحيح من ${min} لـ ${max}`,
      `Must be a whole number from ${min} to ${max}`,
    );
  return null;
}

/** "YYYY-MM-DD" from ISO or DD/MM/YYYY; "invalid" for a day that doesn't exist. */
export function parseDay(value: unknown): string | "invalid" | null {
  if (blank(value)) return null;
  const s = normalizeDigits(String(value)).trim();
  const real = (y: number, m: number, d: number) => {
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return "invalid";
    if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return "invalid";
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  // A full timestamp belongs to the day it falls on at the hotels.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s))
    return hotelDay(s) ?? "invalid";
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T ])/.exec(s);
  if (m) return real(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return real(+m[3], +m[2], +m[1]);
  const t = Date.parse(s);
  return (Number.isNaN(t) ? null : hotelDay(new Date(t))) ?? "invalid";
}

/** End date before start date (a same-day range is fine). */
export function dateOrderError(
  start: unknown,
  end: unknown,
  lang: Lang,
): string | null {
  const s = parseDay(start);
  const e = parseDay(end);
  if (s === "invalid" || e === "invalid")
    return msg(lang, "التاريخ مش صحيح", "The date is not valid");
  if (s && e && e < s)
    return msg(
      lang,
      "تاريخ النهاية مينفعش يكون قبل تاريخ البداية",
      "End date cannot be before the start date",
    );
  return null;
}

/** Today's "YYYY-MM-DD" in Cairo. */
export function cairoToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Birth date not in the future and less than 100 years ago. */
export function birthDateError(value: unknown, lang: Lang): string | null {
  const d = parseDay(value);
  if (!d) return null;
  if (d === "invalid")
    return msg(
      lang,
      "تاريخ الميلاد مش صحيح",
      "Date of birth is not a valid date",
    );
  const today = cairoToday();
  if (d > today || Number(d.slice(0, 4)) < Number(today.slice(0, 4)) - 100)
    return msg(
      lang,
      "تاريخ الميلاد مينفعش يكون في المستقبل أو من أكتر من 100 سنة",
      "Date of birth cannot be in the future or more than 100 years ago",
    );
  return null;
}

/** Max lengths used for free text across forms. */
export const TEXT_LIMITS = {
  note: 2000,
  address: 500,
  short: 200,
} as const;
