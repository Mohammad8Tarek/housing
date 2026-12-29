// Helpers shared by the profiles route modules.
import { withTenant, profilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { findProfileAcrossAllProperties } from "../../lib/cross-property-service.js";
import {
  firstFieldIssue,
  birthDateIssue,
  dateRangeIssue,
  normalizeDigitFields,
  type FieldIssue,
  type FieldKind,
} from "../../validation/field-rules.js";
import { MASKED_VALUE } from "../../lib/sensitive-fields.js";

export const MAX_PROFILE_LIST_ROWS = Number(
  process.env["API_MAX_PROFILE_LIST_ROWS"] ?? 2000,
);

export async function resolveProfileTenant(
  profileId: number,
  preferredPropertyId?: number,
): Promise<{ propertyId: number; profile: any } | null> {
  if (preferredPropertyId && preferredPropertyId > 0) {
    try {
      const [found] = await withTenant(
        preferredPropertyId,
        async (tenantDb) => {
          return tenantDb
            .select()
            .from(profilesTable)
            .where(eq(profilesTable.id, profileId))
            .limit(1);
        },
      );
      if (found) return { propertyId: preferredPropertyId, profile: found };
    } catch {}
  }
  return await findProfileAcrossAllProperties(profileId);
}

// Masks the personally identifiable fields (see lib/sensitive-fields.ts) for
// users without profiles.view_sensitive.
export { filterSensitive } from "../../lib/sensitive-fields.js";

export const MAX_PHOTO_DATA_LENGTH = Number(
  process.env["PROFILE_PHOTO_MAX_DATA_LENGTH"] ?? 3 * 1024 * 1024,
);

export const PHOTO_DATA_RE =
  /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function normalizePhotoData(value: unknown): string | null {
  if (value == null || value === "") return null;
  const photo = String(value);
  if (photo.length > MAX_PHOTO_DATA_LENGTH) {
    throw new Error("Photo is too large");
  }
  if (!PHOTO_DATA_RE.test(photo)) {
    throw new Error("Photo must be a PNG, JPG, WEBP, or GIF image");
  }
  return photo;
}

// ─── Field format rules for profile create / edit / import ─────────────────

// English name parts allow any script: the booking wizard's single name
// field fills them with whatever was typed (often Arabic). The Arabic parts
// must not contain English letters.
export const PROFILE_FIELD_RULES: Record<string, FieldKind> = {
  profileId: "code",
  nationalId: "nationalId",
  phone: "phone",
  email: "email",
  firstName: "name",
  lastName: "name",
  thirdName: "name",
  fourthName: "name",
  firstNameAr: "nameAr",
  lastNameAr: "nameAr",
  thirdNameAr: "nameAr",
  fourthNameAr: "nameAr",
};

/** Excel imports: HR files often repeat the English name in the Arabic column. */
const IMPORT_FIELD_RULES: Record<string, FieldKind> = {
  ...PROFILE_FIELD_RULES,
  firstNameAr: "name",
  lastNameAr: "name",
  thirdNameAr: "name",
  fourthNameAr: "name",
};

/** Turns Arabic-Indic digits into 0-9 in the number-like profile fields. */
export function normalizeProfileDigits(body: Record<string, unknown>): void {
  normalizeDigitFields(body, ["profileId", "nationalId", "phone"]);
}

export const MARITAL_STATUSES = ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"];

/** Empty (not recorded) or a real calendar date as YYYY-MM-DD. */
export function isExpiryDateValue(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (typeof v !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return (
    d.getUTCFullYear() === +m[1] &&
    d.getUTCMonth() === +m[2] - 1 &&
    d.getUTCDate() === +m[3] &&
    +m[1] >= 1900 &&
    +m[1] <= 2200
  );
}

/**
 * The first profile field that breaks its format rule. On edit, `previous`
 * is the stored row: unchanged fields are skipped so old records still save.
 */
export function profileFieldIssue(
  body: Record<string, unknown>,
  previous?: Record<string, unknown> | null,
  opts: { fromImport?: boolean } = {},
): FieldIssue | null {
  const nationality =
    body.nationality !== undefined ? body.nationality : previous?.nationality;
  const rules = opts.fromImport ? IMPORT_FIELD_RULES : PROFILE_FIELD_RULES;
  const issue = firstFieldIssue(body, rules, {
    nationality,
    previous: previous ?? undefined,
  });
  if (issue) return issue;
  const changed = (f: string) =>
    body[f] !== undefined &&
    (!previous || String(body[f] ?? "") !== String(previous[f] ?? ""));
  if (changed("dateOfBirth")) {
    const dob = birthDateIssue(body.dateOfBirth);
    if (dob) return dob;
  }
  for (const [field, ar, en] of [
    ["idExpiryDate", "تاريخ انتهاء البطاقة", "ID card expiry date"],
    ["passportExpiryDate", "تاريخ انتهاء جواز السفر", "Passport expiry date"],
    ["contractStartDate", "تاريخ بداية العقد", "Contract start date"],
  ] as const) {
    if (changed(field) && !isExpiryDateValue(body[field])) {
      return {
        field,
        ar: `${ar} لازم يكون تاريخ صحيح (يوم/شهر/سنة)`,
        en: `${en} must be a valid date`,
      };
    }
  }
  if (
    changed("maritalStatus") &&
    !["", MASKED_VALUE, ...MARITAL_STATUSES].includes(
      String(body.maritalStatus ?? ""),
    )
  )
    return {
      field: "maritalStatus",
      ar: "الحالة الاجتماعية غير معروفة",
      en: "Unknown marital status",
    };
  if (changed("contractEndDate") || changed("hireDate")) {
    const hire =
      body.hireDate !== undefined ? body.hireDate : previous?.hireDate;
    const end =
      body.contractEndDate !== undefined
        ? body.contractEndDate
        : previous?.contractEndDate;
    const range = dateRangeIssue(hire, end, "contractEndDate");
    if (range)
      return {
        ...range,
        ar: range.ar
          .replace("تاريخ النهاية", "تاريخ نهاية العقد")
          .replace("تاريخ البداية", "تاريخ التعيين"),
        en: range.en
          .replace("End date", "Contract end date")
          .replace("start date", "hire date")
          .replace("Start date", "Hire date"),
      };
  }
  return null;
}
