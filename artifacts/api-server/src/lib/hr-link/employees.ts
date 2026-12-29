/**
 * hr-link/employees.ts — what an employee read from the HR web system means for
 * the profiles of one property: new, changed, the same, or to be checked by a
 * person. Pure functions, no database.
 */
import { z } from "zod";
import { splitCompoundName } from "../bilingual-translator.js";

// The only fields accepted from the bridge; anything else is dropped here
// (and is not sent by the bridge in the first place).
const text = z
  .union([z.string(), z.number(), z.boolean()])
  .nullish()
  .transform((v) =>
    v === null || v === undefined
      ? ""
      : String(v).trim().replace(/\s+/g, " ").slice(0, 300),
  );
export const HrRowSchema = z.object({
  EmployeeCode: text,
  Name: text,
  Arabic_Name: text,
  LocationName: text,
  DepartmentName: text,
  PositionName: text,
  LevelCode: text,
  LevelName: text,
  HiringDate: text,
  HiringDateString: text,
  Sex: text,
  Gender: text,
  Active: z.boolean().nullish(),
});
export type HrRow = z.output<typeof HrRowSchema>;

export type Gender = "M" | "F";

export interface HrEmployee {
  code: string;
  nameEn: string;
  nameAr: string;
  location: string;
  department: string;
  jobTitle: string;
  level: string;
  /** YYYY-MM-DD, or "" when HR gives none */
  hireDate: string;
  /** null when HR does not say */
  gender: Gender | null;
  active: boolean;
}

const CAIRO_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Cairo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * "/Date(1388527200000)/" (midnight in Egypt as UTC milliseconds) or an ISO
 * date, as YYYY-MM-DD. Other text ("03/04/2014") is refused: day and month
 * cannot be told apart. .NET's empty date (year 1) is no date.
 */
export function hrDate(...values: string[]): string {
  for (const value of values) {
    const ms = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)?.[1];
    if (ms !== undefined) {
      const date = new Date(Number(ms));
      if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 1940)
        return CAIRO_DAY.format(date);
      continue;
    }
    const iso = /^(\d{4})-\d{2}-\d{2}(?=$|[T ])/.exec(value);
    if (iso && Number(iso[1]) >= 1940) return value.slice(0, 10);
  }
  return "";
}

function hrGender(...values: string[]): Gender | null {
  for (const raw of values) {
    const v = raw.toLowerCase();
    if (["1", "m", "male", "ذكر"].includes(v)) return "M";
    if (["2", "f", "female", "أنثى", "انثى"].includes(v)) return "F";
  }
  return null;
}

export function toHrEmployee(row: HrRow): HrEmployee | null {
  if (!row.EmployeeCode || !(row.Name || row.Arabic_Name)) return null;
  return {
    code: row.EmployeeCode,
    nameEn: row.Name,
    nameAr: row.Arabic_Name,
    location: row.LocationName,
    department: row.DepartmentName,
    jobTitle: row.PositionName,
    // Housing levels are the HR codes ("3"); a level name gives its number.
    level:
      row.LevelCode || /\d+/.exec(row.LevelName)?.[0] || row.LevelName || "",
    hireDate: hrDate(row.HiringDate, row.HiringDateString),
    gender: hrGender(row.Sex, row.Gender),
    active: row.Active !== false,
  };
}

// ── Comparing with the profiles already here ────────────────────────────────

const NAME_PARTS_EN = ["firstName", "lastName", "thirdName", "fourthName"];
const NAME_PARTS_AR = NAME_PARTS_EN.map((k) => `${k}Ar`);

const joinParts = (profile: Record<string, any>, parts: string[]): string =>
  parts
    .map((k) => String(profile[k] ?? "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ");

/** Spelling differences that do not make another name. */
const nameWords = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .split(/[\s.\-_']+/)
    .filter(Boolean);

/** Same first name and, when both have more, one more name in common. */
function namesAgree(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  if (!x.length || !y.length || x[0] !== y[0]) return false;
  if (x.length === 1 || y.length === 1) return true;
  return x.slice(1).some((w) => y.slice(1).includes(w));
}

/**
 * The HR name replaces ours only when it says something ours does not: a
 * shorter form of a name already saved in full changes nothing.
 */
function nameIsNews(hr: string, ours: string): boolean {
  const have = new Set(nameWords(ours));
  return nameWords(hr).some((w) => !have.has(w));
}

function splitInto(
  name: string,
  parts: string[],
  arabic: boolean,
): Record<string, string> {
  const s = splitCompoundName(name, arabic);
  const values = [s.first, s.second, s.third, s.fourth];
  return Object.fromEntries(parts.map((k, i) => [k, values[i] ?? ""]));
}

/** The name columns of a profile made from the HR names. */
export function hrNameColumns(e: HrEmployee): Record<string, string> {
  return {
    ...splitInto(e.nameEn, NAME_PARTS_EN, false),
    ...splitInto(e.nameAr, NAME_PARTS_AR, true),
  };
}

export type ChangeField =
  | "name"
  | "nameAr"
  | "department"
  | "jobTitle"
  | "level"
  | "hireDate"
  | "worksAt";
export interface Change {
  field: ChangeField;
  from: string;
  to: string;
}

/** What HR has that this profile does not, and the columns to write for it. */
export function profileChanges(
  e: HrEmployee,
  profile: Record<string, any>,
): { changes: Change[]; columns: Record<string, string> } {
  const changes: Change[] = [];
  const columns: Record<string, string> = {};
  const change = (
    field: ChangeField,
    from: string,
    to: string,
    set: Record<string, string>,
  ) => {
    changes.push({ field, from, to });
    Object.assign(columns, set);
  };
  // `ours` may be the English and the Arabic text of the same thing.
  const differs = (hr: string, ...ours: unknown[]) =>
    hr !== "" &&
    ours.every(
      (v) =>
        String(v ?? "")
          .trim()
          .toLowerCase() !== hr.toLowerCase(),
    );

  const oursEn = joinParts(profile, NAME_PARTS_EN);
  if (e.nameEn && nameIsNews(e.nameEn, oursEn))
    change("name", oursEn, e.nameEn, splitInto(e.nameEn, NAME_PARTS_EN, false));
  const oursAr = joinParts(profile, NAME_PARTS_AR);
  if (e.nameAr && nameIsNews(e.nameAr, oursAr))
    change(
      "nameAr",
      oursAr,
      e.nameAr,
      splitInto(e.nameAr, NAME_PARTS_AR, true),
    );
  // The Arabic text belongs to the old value, so it is cleared and filled
  // again from the dictionary when the row is saved.
  if (differs(e.department, profile.department, profile.departmentAr))
    change("department", profile.department ?? "", e.department, {
      department: e.department,
      departmentAr: "",
    });
  if (differs(e.jobTitle, profile.jobTitle, profile.jobTitleAr))
    change("jobTitle", profile.jobTitle ?? "", e.jobTitle, {
      jobTitle: e.jobTitle,
      jobTitleAr: "",
    });
  if (differs(e.level, profile.level))
    change("level", profile.level ?? "", e.level, { level: e.level });
  if (differs(e.hireDate, String(profile.hireDate ?? "").slice(0, 10)))
    change("hireDate", profile.hireDate ?? "", e.hireDate, {
      hireDate: e.hireDate,
    });
  // Housing staff word this their own way, so it is only filled when empty.
  if (e.location && !String(profile.companyName ?? "").trim())
    change("worksAt", "", e.location, { companyName: e.location });
  return { changes, columns };
}

const codeKey = (code: unknown) =>
  String(code ?? "")
    .trim()
    .toLowerCase();
const unpadded = (code: unknown) => codeKey(code).replace(/^0+(?=.)/, "");

/** Finds a profile by employee number; "0129" and "129" are the same. */
export function profileFinder<T extends { profileId: string }>(
  profiles: T[],
): (code: string) => T | undefined {
  const exact = new Map<string, T>();
  const loose = new Map<string, T>();
  for (const p of profiles) {
    exact.set(codeKey(p.profileId), p);
    loose.set(unpadded(p.profileId), p);
  }
  return (code) => exact.get(codeKey(code)) ?? loose.get(unpadded(code));
}

export type RowKind =
  /** no profile has this number */
  | "new"
  /** HR has something this profile does not */
  | "update"
  | "same"
  /** the number belongs to a profile with another name (another hotel's staff
   *  can carry the same number): changed only when a person confirms it */
  | "check"
  /** not here, and no longer active in HR: never added */
  | "inactive";

export interface ReviewRow extends HrEmployee {
  kind: RowKind;
  changes: Change[];
  /** The name saved here, for "check" rows. */
  savedName?: string;
}

export function reviewRow(
  e: HrEmployee,
  profile: Record<string, any> | undefined,
): ReviewRow {
  if (!profile)
    return { ...e, kind: e.active ? "new" : "inactive", changes: [] };
  const { changes } = profileChanges(e, profile);
  const en = joinParts(profile, NAME_PARTS_EN);
  const ar = joinParts(profile, NAME_PARTS_AR);
  if (!namesAgree(e.nameEn, en) && !namesAgree(e.nameAr, ar))
    return { ...e, kind: "check", changes, savedName: ar || en };
  return { ...e, kind: changes.length ? "update" : "same", changes };
}
