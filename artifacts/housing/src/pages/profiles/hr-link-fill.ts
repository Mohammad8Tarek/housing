// Puts an employee read from HR (HR Link) into the new profile form: only
// where nobody typed, and never a mix of two employees. Pure functions.
import {
  translateDepartment,
  translateJobTitle,
} from "@/lib/bilingual-hospitality-dict";
import type { ReviewRow } from "@/pages/settings/components/hr-link-shared";
import type { ProfileForm } from "./types";

/** The form's fields HR fills, and the two full names as one text each. */
export const HR_FILLED = [
  "name",
  "nameAr",
  "nationalId",
  "nationality",
  "dateOfBirth",
  "gender",
  "phone",
  "email",
  "address",
  "maritalStatus",
  "department",
  "jobTitle",
  "level",
  "section",
  "hireDate",
  "contractType",
  "contractStartDate",
  "contractEndDate",
  "photo",
] as const;
export type HrField = (typeof HR_FILLED)[number];
export type HrValues = Partial<Record<HrField, string>>;

/** What the server shows in place of data this person may not see. */
const HIDDEN = "***";

interface ListItem {
  value: string;
  valueAr?: string | null;
  extraValue?: string | null;
}
const same = (a: string | null | undefined, b: string) =>
  (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();
/** The list's own entry for what HR calls it, in either language. */
const inList = <T extends ListItem>(list: T[], text: string): T | undefined =>
  text
    ? list.find((i) => same(i.value, text) || same(i.valueAr, text))
    : undefined;

export function hrValues(
  row: ReviewRow,
  lists: { departments: ListItem[]; jobTitles: ListItem[] },
): { values: HrValues; hidden: HrField[] } {
  const jobTitle = inList(lists.jobTitles, row.jobTitle);
  const all: HrValues = {
    name: row.nameEn,
    nameAr: row.nameAr,
    nationalId: row.nationalId,
    nationality: row.nationality,
    dateOfBirth: row.dateOfBirth,
    gender: row.gender ?? "",
    phone: row.phone,
    email: row.email,
    address: row.address,
    maritalStatus: row.maritalStatus,
    department: inList(lists.departments, row.department)?.value,
    jobTitle: jobTitle?.value,
    level: row.level || jobTitle?.extraValue || "",
    section: row.section,
    hireDate: row.hireDate,
    contractType: row.contractType,
    contractStartDate: row.contractStartDate,
    contractEndDate: row.contractEndDate,
    photo: row.photo,
  };
  all.department ??= inEnglish(row.department, translateDepartment);
  all.jobTitle ??= inEnglish(row.jobTitle, translateJobTitle);
  const hidden = HR_FILLED.filter((f) => all[f] === HIDDEN);
  for (const f of hidden) delete all[f];
  return { values: all, hidden };
}

type Translate = (text: string, to: "ar" | "en") => string;
const inEnglish = (text: string, translate: Translate): string =>
  /[\u0600-\u06FF]/.test(text) ? translate(text, "en") || text : text;

/** The Arabic text that goes with a department or job title. */
export const arabicOf = (
  value: string,
  list: ListItem[],
  translate: Translate,
): string => inList(list, value)?.valueAr || (value && translate(value, "ar"));

/**
 * Which fields change. `start` is what the empty form holds by itself, `last`
 * what the previous fetch put there: both may be replaced. Anything else was
 * `typed` and stays; it is also in `kept` when HR says something else.
 */
export function fillFromHr(
  now: HrValues,
  start: HrValues,
  last: HrValues,
  hr: HrValues,
): { set: HrValues; last: HrValues; typed: HrField[]; kept: HrField[] } {
  const set: HrValues = {};
  const filled: HrValues = {};
  const typed: HrField[] = [];
  const kept: HrField[] = [];
  for (const field of HR_FILLED) {
    const current = now[field] ?? "";
    const value = hr[field] ?? "";
    const byHr = !!last[field] && current === last[field];
    if (current && current !== start[field] && !byHr) {
      typed.push(field);
      if (value && !same(current, value)) kept.push(field);
    } else if (value) {
      filled[field] = value;
      if (value !== current) set[field] = value;
    } else if (byHr) {
      // The employee fetched before had one; this one does not.
      set[field] = start[field] ?? "";
    }
  }
  return { set, last: filled, typed, kept };
}

/** The numbers of these kinds have no profile here yet. */
export const isNewHere = (row: ReviewRow): boolean =>
  ["new", "duplicate", "inactive"].includes(row.kind);
