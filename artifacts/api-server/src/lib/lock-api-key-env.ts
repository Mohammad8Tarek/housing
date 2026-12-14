// ─── Lock API key env-var allowlist ─────────────────────────────────────────
//
// An Onity HTTP lock server is configured with the *name* of the environment
// variable that holds its API key (`config.apiKeyEnv`); the server reads
// `process.env[apiKeyEnv]` and sends it to the configured lock URL. Without a
// restriction, anyone allowed to edit the lock config could name any secret
// (DATABASE_URL, SESSION_SECRET, ...) and have it sent to a URL they choose.
//
// Only variables whose names start with a lock-vendor prefix are accepted,
// both when the config is saved (Zod) and again when the key is read, so a
// value stored before this check existed is ignored too.

export const LOCK_API_KEY_ENV_PATTERN = /^(HOTEK|LOCK|ONITY)_[A-Z0-9_]{1,60}$/;

export function isAllowedLockApiKeyEnv(name: unknown): name is string {
  return typeof name === "string" && LOCK_API_KEY_ENV_PATTERN.test(name);
}

/** Reads the lock API key, or undefined when the name is not allowlisted. */
export function readLockApiKey(name: unknown): string | undefined {
  if (!isAllowedLockApiKeyEnv(name)) return undefined;
  const value = process.env[name];
  return value ? value : undefined;
}

/** True for an absolute http:// or https:// URL. */
export function isHttpUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
