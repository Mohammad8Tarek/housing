/**
 * hr-link/employees.ts — what an employee read from the HR web system means for
 * the profiles of one property: new, changed, the same, or to be checked by a
 * person. Pure functions, no database.
 */
import { z } from "zod";
import { findCountry } from "@workspace/report-rows/countries";
import {
  birthDateIssue,
  cairoToday,
  emailIssue,
  nationalIdIssue,
  normalizeDigits,
  phoneIssue,
} from "../../validation/field-rules.js";
import { splitCompoundName } from "../bilingual-translator.js";
import { egyptianNidToDob } from "../national-id.js";
import { normalizePhoneNumber } from "../whatsapp/templates.js";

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
  SectionName: text,
  PositionName: text,
  LevelCode: text,
  LevelName: text,
  HiringDate: text,
  HiringDateString: text,
  Gender: text,
  // HR sends 1 or 0.
  Active: text.transform((v) => !/^(0|false|no)$/i.test(v)),
  IdNumber: text,
  BirthDate: text,
  Nationality: text,
  Mobile: text,
  Email: text,
  Address: text,
  ContractExpireDate: text,
  ContractDate: text,
  ContractType: text,
  MaritalStatus: text,
  // A data URL; only when one employee was asked for.
  Photo: z
    .string()
    .max(3_000_000)
    .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
    .nullish()
    .catch(null),
  // Part of this employee's data could not be read.
  Incomplete: z.boolean().nullish(),
});
export type HrRow = z.output<typeof HrRowSchema>;

export type Gender = "M" | "F";

type MaritalStatus = "SINGLE" | "MARRIED" | "DIVORCED" | "WIDOWED";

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
  // "" where HR gives nothing Housing can use
  nationalId: string;
  nationality: string;
  dateOfBirth: string;
  phone: string;
  email: string;
  address: string;
  contractEndDate: string;
  /** A contract end that has already passed: shown, never saved. */
  endedContract: string;
  section: string;
  contractType: string;
  contractStartDate: string;
  maritalStatus: MaritalStatus | "";
  photo: string;
  incomplete: boolean;
}

/**
 * "/Date(1388527200000)/" (midnight in Egypt as UTC milliseconds) or an ISO
 * date, as YYYY-MM-DD. Other text ("03/04/2014") is refused: day and month
 * cannot be told apart. .NET's empty date (year 1) is no date.
 */
export function hrDate(...values: string[]): string {
  for (const value of values) {
    const ms = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)?.[1];
    if (ms !== undefined) {
      // Midnight in Egypt is 21:00 or 22:00 UTC the day before. Which of the
      // two a year had differs between HR's calendar and ours, so not asked.
      const date = new Date(Number(ms) + 3 * 3_600_000);
      if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 1940)
        return date.toISOString().slice(0, 10);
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
    if (["2", "f", "female", "أنثى", "انثى", "انثي", "أنثي"].includes(v))
      return "F";
  }
  return null;
}

/** HR's words for it, in either language and for a man or a woman. */
function hrMaritalStatus(raw: string): MaritalStatus | "" {
  const v = raw.toLowerCase().replace(/[أإآ]/g, "ا");
  if (/^(single|unmarried|bachelor|اعزب|عزباء|انس[ةه])/.test(v))
    return "SINGLE";
  if (/^(married|متزوج)/.test(v)) return "MARRIED";
  if (/^(divorced|مطلق)/.test(v)) return "DIVORCED";
  if (/^(widow|ارمل)/.test(v)) return "WIDOWED";
  return "";
}

/** Digit 13 of an Egyptian national ID: odd for a man, even for a woman. */
const genderInId = (id: string): Gender | null =>
  egyptianNidToDob(id) ? (Number(id[12]) % 2 ? "M" : "F") : null;

/** The value our lists use ("Egyptian"); "" for a text that is no country. */
function hrNationality(raw: string): string {
  const v = raw.replace(/ى/g, "ي");
  return (findCountry(v) ?? findCountry(v.replace(/[ةه]$/, "")))?.value ?? "";
}

/** The first usable number: HR may hold two, or signs around one. */
function hrPhone(raw: string): string {
  for (const part of normalizeDigits(raw).split(/[/\\,،;|]|\s-\s/)) {
    const v = part.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
    if (v.length >= 10 && !phoneIssue(v)) return v;
  }
  return "";
}

export function toHrEmployee(row: HrRow): HrEmployee | null {
  if (!row.EmployeeCode || !(row.Name || row.Arabic_Name)) return null;
  const id = normalizeDigits(row.IdNumber).replace(/\s+/g, "");
  const nationalId = nationalIdIssue(id) ? "" : id;
  const born = hrDate(row.BirthDate) || egyptianNidToDob(nationalId) || "";
  // HR's "no end" is a date far away.
  const end = hrDate(row.ContractExpireDate);
  const contractEnd = end > "2100" ? "" : end;
  const ended = contractEnd !== "" && contractEnd < cairoToday();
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
    gender: hrGender(row.Gender) ?? genderInId(nationalId),
    active: row.Active !== false,
    nationalId,
    nationality: hrNationality(row.Nationality),
    dateOfBirth: birthDateIssue(born) ? "" : born,
    phone: hrPhone(row.Mobile),
    email: emailIssue(row.Email) ? "" : row.Email.toLowerCase(),
    address: row.Address,
    // A date in the past would end the stay and the door key of someone who
    // is still at work: HR often records a renewal late.
    contractEndDate: ended ? "" : contractEnd,
    endedContract: ended ? contractEnd : "",
    section: row.SectionName,
    contractType: row.ContractType,
    contractStartDate: hrDate(row.ContractDate),
    maritalStatus: hrMaritalStatus(row.MaritalStatus),
    photo: row.Photo ?? "",
    incomplete: row.Incomplete === true,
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
  | "worksAt"
  | PersonalField
  | "photo";
export interface Change {
  field: ChangeField;
  from: string;
  to: string;
  /** Housing holds another value: replaced only when a person says so. */
  typed?: true;
}

type PersonalField =
  | "nationalId"
  | "nationality"
  | "dateOfBirth"
  | "gender"
  | "phone"
  | "email"
  | "address"
  | "contractEndDate"
  | "section"
  | "contractType"
  | "contractStartDate"
  | "maritalStatus";

const looseText = (v: string) => nameWords(v).join(" ");
const day = (v: string) => v.slice(0, 10);
/** Personal data, and when two spellings of it are the same thing. */
const PERSONAL: Record<PersonalField, (v: string) => string> = {
  nationalId: (v) => normalizeDigits(v).replace(/\s+/g, "").toLowerCase(),
  nationality: (v) => hrNationality(v) || looseText(v),
  dateOfBirth: day,
  gender: (v) => v,
  phone: normalizePhoneNumber,
  email: (v) => v.toLowerCase(),
  address: looseText,
  contractEndDate: day,
  section: looseText,
  contractType: looseText,
  contractStartDate: day,
  maritalStatus: (v) => v,
};
/** Hidden from users without profiles.view_sensitive. */
export const SENSITIVE_CHANGES: ChangeField[] = [
  "nationalId",
  "phone",
  "address",
  "maritalStatus",
];

/** The personal columns of a profile made from HR. */
export function hrPersonalColumns(e: HrEmployee): Record<string, string> {
  return {
    nationalId: e.nationalId,
    nationality: e.nationality,
    dateOfBirth: e.dateOfBirth,
    phone: e.phone,
    email: e.email,
    address: e.address,
    ...(e.contractEndDate && { contractEndDate: e.contractEndDate }),
    section: e.section,
    contractType: e.contractType,
    ...(e.contractStartDate && { contractStartDate: e.contractStartDate }),
    maritalStatus: e.maritalStatus,
  };
}

/**
 * What HR has that this profile does not, and the columns to write for it.
 * Personal data typed in Housing is replaced only with `replaceTyped`.
 */
export function profileChanges(
  e: HrEmployee,
  profile: Record<string, any>,
  replaceTyped = false,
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

  for (const field of Object.keys(PERSONAL) as PersonalField[]) {
    const to = e[field] ?? "";
    const from = String(profile[field] ?? "").trim();
    if (!to || PERSONAL[field](to) === PERSONAL[field](from)) continue;
    // An open contract has no end date by design.
    if (field === "contractEndDate" && profile.openContract) continue;
    const typed = from !== "" && !/^[-–—]+$/.test(from);
    changes.push({ field, from, to, ...(typed && { typed }) });
    if (!typed || replaceTyped) columns[field] = to;
  }
  // A photo is only filled in, never replaced.
  if (e.photo && !profile.photoUrl)
    change("photo", "", "", { photoUrl: e.photo });
  return { changes, columns };
}

const codeKey = (code: unknown) =>
  String(code ?? "")
    .trim()
    .toLowerCase();
const unpadded = (code: unknown) => codeKey(code).replace(/^0+(?=.)/, "");

/** Finds the profile, other than this employee's own, with a national ID. */
export function idOwnerFinder<T extends { profileId: string }>(
  profiles: (T & { nationalId?: string | null })[],
): (e: HrEmployee, own?: T) => T | undefined {
  const byId = new Map<string, T[]>();
  for (const p of profiles) {
    const id = PERSONAL.nationalId(p.nationalId ?? "");
    if (id) byId.set(id, [...(byId.get(id) ?? []), p]);
  }
  return (e, own) =>
    e.nationalId
      ? byId.get(PERSONAL.nationalId(e.nationalId))?.find((p) => p !== own)
      : undefined;
}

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
  /** only personal data typed here differs: a person chooses which one stays */
  | "differs"
  | "same"
  /** the number belongs to a profile with another name (another hotel's staff
   *  can carry the same number): changed only when a person confirms it */
  | "check"
  /** the number is new, but the national ID is another profile's: never
   *  added, or the same person would be here twice */
  | "duplicate"
  /** not here, and no longer active in HR: never added */
  | "inactive";

export interface ReviewRow extends HrEmployee {
  kind: RowKind;
  changes: Change[];
  /** The name saved here, for "check" rows. */
  savedName?: string;
  /** The profile here that already has this national ID. */
  idOwner?: string;
}

export function reviewRow(
  hr: HrEmployee,
  profile: Record<string, any> | undefined,
  idOwner?: Record<string, any>,
): ReviewRow {
  const nameHere = (p: Record<string, any>) =>
    joinParts(p, NAME_PARTS_AR) || joinParts(p, NAME_PARTS_EN);
  const owner = idOwner && {
    idOwner: `${idOwner.profileId} ${nameHere(idOwner)}`.trim(),
  };
  if (!profile) {
    const kind = !hr.active ? "inactive" : owner ? "duplicate" : "new";
    return { ...hr, ...owner, kind, changes: [] };
  }
  // Two profiles must not end up with one national ID.
  const e = owner ? { ...hr, nationalId: "" } : hr;
  const { changes } = profileChanges(e, profile);
  const row = { ...e, ...owner, changes };
  const en = joinParts(profile, NAME_PARTS_EN);
  const ar = joinParts(profile, NAME_PARTS_AR);
  if (!namesAgree(e.nameEn, en) && !namesAgree(e.nameAr, ar))
    return { ...row, kind: "check", savedName: nameHere(profile) };
  const kind = changes.some((c) => !c.typed)
    ? "update"
    : changes.length
      ? "differs"
      : "same";
  return { ...row, kind };
}
