// Personally identifiable profile fields and the permission that unlocks them.
// Users without profiles.view_sensitive get "***" in place of these values
// wherever profile data is returned (lists, dashboards, reports, exports).
import { hasPermission } from "../middlewares/permissions.js";

export const SENSITIVE_PROFILE_FIELDS = [
  "nationalId",
  "national_id",
  "phone",
  "address",
  "idImage",
  "id_image",
  "photoUrl",
  "photo_url",
  "maritalStatus",
  "marital_status",
] as const;

export const MASKED_VALUE = "***";

// Same kind of data under other names in report rows (reservation guests,
// hosting companions, room occupant lists). Masked by maskSensitiveDeep.
const OTHER_PERSONAL_KEYS = [
  "guestIdCardNumber",
  "guestPhone",
  "idNumber",
  "occupantPhones",
];

const SENSITIVE_SET = new Set<string>([
  ...SENSITIVE_PROFILE_FIELDS,
  ...OTHER_PERSONAL_KEYS,
]);

/** True when the request's user may see sensitive profile fields. */
export function canViewSensitive(req: any): boolean {
  const authUser = req?.authUser;
  return !!authUser && hasPermission(authUser, "profiles", "view_sensitive");
}

/** Copy of `obj` with every non-empty sensitive field set to "***". */
export function maskSensitiveRecord<T extends Record<string, any>>(obj: T): T {
  const out: Record<string, any> = { ...obj };
  for (const field of SENSITIVE_PROFILE_FIELDS) {
    if (field in out && out[field]) out[field] = MASKED_VALUE;
  }
  return out as T;
}

/**
 * Mask sensitive fields at any depth (rows that embed a profile object, such
 * as `{ ..., profile: { phone } }`). Dates and other non-plain objects are
 * left untouched.
 */
export function maskSensitiveDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskSensitiveDeep) as T;
  if (!value || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, any>)) {
    out[k] = SENSITIVE_SET.has(k) && v ? MASKED_VALUE : maskSensitiveDeep(v);
  }
  return out as T;
}

/** `value` unchanged for users allowed to see sensitive fields, else masked. */
export function maskSensitiveFor<T>(req: any, value: T): T {
  return canViewSensitive(req) ? value : maskSensitiveDeep(value);
}

/**
 * Top-level masking of profile rows for users without
 * profiles.view_sensitive (the profile list's behaviour).
 */
export function filterSensitive<T extends Record<string, any>>(
  records: T[],
  req: any,
): T[];
export function filterSensitive<T extends Record<string, any>>(
  records: T,
  req: any,
): T;
export function filterSensitive(records: any, req: any): any {
  if (canViewSensitive(req)) return records;
  return Array.isArray(records)
    ? records.map(maskSensitiveRecord)
    : maskSensitiveRecord(records);
}
