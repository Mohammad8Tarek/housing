/**
 * stored-employee.ts — what of the signed-in resident is kept on the device.
 *
 * The profile object the server returns includes the national ID. The app
 * only shows it on the profile screen, where it comes fresh from the server,
 * so it is never written to localStorage, sessionStorage, native Preferences
 * or the persisted query cache.
 */

/** Fields of the profile that must not be written to device storage. */
const NOT_STORED_FIELDS = new Set(["nationalId"]);

/** JSON.stringify replacer that drops fields we don't keep on the device. */
export function storageReplacer(key: string, value: unknown): unknown {
  return NOT_STORED_FIELDS.has(key) ? undefined : value;
}

/** The resident profile as JSON for device storage, without the national ID. */
export function storedEmployeeJson(employee: unknown): string {
  return JSON.stringify(employee, storageReplacer);
}

/**
 * Rewrites a stored profile JSON without the fields we no longer keep.
 * Returns null when the value is unchanged or not valid JSON.
 */
export function scrubStoredEmployeeJson(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const cleaned = storedEmployeeJson(JSON.parse(raw));
    return cleaned === raw ? null : cleaned;
  } catch {
    return null;
  }
}

/** Removes the national ID from a profile already stored by an older version. */
export function scrubWebStorageEmployee(): void {
  for (const storage of [
    typeof localStorage !== "undefined" ? localStorage : undefined,
    typeof sessionStorage !== "undefined" ? sessionStorage : undefined,
  ]) {
    if (!storage) continue;
    try {
      const cleaned = scrubStoredEmployeeJson(
        storage.getItem("portal_employee"),
      );
      if (cleaned) storage.setItem("portal_employee", cleaned);
    } catch {
      /* storage unavailable */
    }
  }
}
