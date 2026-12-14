// ─── Sensitive-field redaction for audit logs ───────────────────────────────
//
// Request and response bodies are copied into activity_logs. Any field whose
// name looks like a secret or a personal identifier is replaced with
// "[REDACTED]" before it is stored. Matching is by pattern, case-insensitive,
// on the words of the key (camelCase, snake_case and kebab-case are split), so
// smtpPass, otp_code, newPin, nationalId and X-Api-Key are all caught without
// listing every spelling.

export const REDACTED = "[REDACTED]";

// A key is sensitive when one of its words is one of these.
const SENSITIVE_WORDS = new Set([
  "password",
  "passwords",
  "passwd",
  "pwd",
  "pass",
  "passcode",
  "passphrase",
  "secret",
  "secrets",
  "token",
  "tokens",
  "otp",
  "pin",
  "cvv",
  "cvc",
  "ssn",
  "passport",
  "cookie",
  "cookies",
  "authorization",
  "credential",
  "credentials",
  "iban",
]);

// ...or when the joined key contains one of these.
const SENSITIVE_FRAGMENTS = [
  "password",
  "apikey",
  "privatekey",
  "accesskey",
  "secretkey",
  "nationalid",
  "nationalnumber",
  "cardnumber",
  "accountnumber",
  "sessionid",
  "pinhash",
  "otpcode",
];

function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveKey(key: string): boolean {
  const words = keyWords(key);
  if (words.some((w) => SENSITIVE_WORDS.has(w))) return true;
  const joined = words.join("");
  return SENSITIVE_FRAGMENTS.some((f) => joined.includes(f));
}

/**
 * Returns a copy of `value` with every sensitive key's value replaced, at any
 * depth (arrays included). Deeper than `maxDepth` levels the whole subtree is
 * dropped rather than stored unredacted; arrays keep their first 30 items.
 */
export function redactSensitive(value: unknown, depth = 0, maxDepth = 6): any {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (depth > maxDepth) return "[TRUNCATED]";
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 30)
      .map((item) => redactSensitive(item, depth + 1, maxDepth));
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    clean[k] = isSensitiveKey(k)
      ? REDACTED
      : redactSensitive(v, depth + 1, maxDepth);
  }
  return clean;
}

/** Redacts sensitive query-string values in a request URL path. */
export function redactUrlQuery(url: string): string {
  const q = url.indexOf("?");
  if (q < 0) return url;
  const params = new URLSearchParams(url.slice(q + 1));
  let changed = false;
  for (const key of [...new Set(params.keys())]) {
    if (isSensitiveKey(key)) {
      params.set(key, REDACTED);
      changed = true;
    }
  }
  return changed ? `${url.slice(0, q)}?${params.toString()}` : url;
}
