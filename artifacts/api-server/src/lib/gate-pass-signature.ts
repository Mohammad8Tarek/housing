/**
 * Gate pass QR signing and verification.
 *
 * A resident's gate pass QR carries
 *   SUNRISE:GATE:P{propertyId}:E{employeeId}:PID{profileId}:R{roomNumber}:SIG{sig}
 * where `sig` is the first 16 hex chars of
 *   HMAC-SHA256(GATE_SECRET, "{profileId}:{employeeId}:{propertyId}:{roomNumber}").
 *
 * Every scan must verify that signature over exactly the fields it carries;
 * an unsigned, malformed or legacy (`SUNRISE_RESIDENT:`) payload is rejected.
 *
 * The secret is GATE_SECRET when set. Otherwise the server uses a random
 * secret it generated once and keeps in the database (gate-secret-store.ts),
 * so it survives restarts and redeploys. If neither is available in
 * production, signing and verifying fail closed (callers answer 503); outside
 * production a random per-boot secret is used so local development still works.
 */
import crypto from "node:crypto";

export const GATE_PASS_PREFIX = "SUNRISE:GATE:";
const LEGACY_PREFIX = "SUNRISE_RESIDENT:";
const SIGNATURE_HEX_LENGTH = 16;

const SIGNED_PASS_RE =
  /^SUNRISE:GATE:P(\d+):E(.+?):PID(\d+):R(.*):SIG([0-9a-fA-F]{16})$/;

let devSecret: string | undefined;
let storedSecret: string | undefined;

/** Install (or clear) the database-stored secret used when GATE_SECRET is unset. */
export function setStoredGateSecret(secret: string | null | undefined): void {
  storedSecret = secret?.trim() || undefined;
}

/**
 * The gate signing secret, or null when none is available in production.
 * Order: GATE_SECRET, then the database-stored secret, then (outside
 * production only) a random per-boot secret.
 */
export function getGateSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const configured = env["GATE_SECRET"]?.trim();
  if (configured) return configured;
  if (storedSecret) return storedSecret;
  if (env["NODE_ENV"] === "production") return null;
  devSecret ??= crypto.randomBytes(32).toString("hex");
  return devSecret;
}

export type GatePassFields = {
  profileId: number;
  employeeId: string;
  propertyId: number;
  roomNumber: string;
};

function signedMessage(f: GatePassFields): string {
  return `${f.profileId}:${f.employeeId}:${f.propertyId}:${f.roomNumber}`;
}

export function signGatePass(fields: GatePassFields, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(signedMessage(fields))
    .digest("hex")
    .slice(0, SIGNATURE_HEX_LENGTH);
}

export function buildGatePassPayload(
  fields: GatePassFields,
  secret: string,
): { payload: string; signature: string } {
  const signature = signGatePass(fields, secret);
  return {
    payload: `${GATE_PASS_PREFIX}P${fields.propertyId}:E${fields.employeeId}:PID${fields.profileId}:R${fields.roomNumber}:SIG${signature}`,
    signature,
  };
}

export type GatePassVerifyResult =
  | { ok: true; pass: GatePassFields }
  | {
      ok: false;
      reason: "MALFORMED" | "LEGACY_UNSIGNED" | "BAD_SIGNATURE";
    };

/**
 * Parse a scanned payload and check its signature in constant time over the
 * exact fields it carries. Never trusts any field of a payload that fails.
 */
export function verifyGatePassPayload(
  rawPayload: string,
  secret: string,
): GatePassVerifyResult {
  const payload = String(rawPayload ?? "").trim();
  if (payload.startsWith(LEGACY_PREFIX)) {
    return { ok: false, reason: "LEGACY_UNSIGNED" };
  }
  const m = SIGNED_PASS_RE.exec(payload);
  if (!m) return { ok: false, reason: "MALFORMED" };

  const pass: GatePassFields = {
    propertyId: Number(m[1]),
    employeeId: m[2],
    profileId: Number(m[3]),
    roomNumber: m[4],
  };
  // Canonical numbers only (no leading zeros): the signed message is built
  // from these values, so "P01" must not stand in for "P1".
  if (
    !Number.isSafeInteger(pass.propertyId) ||
    !Number.isSafeInteger(pass.profileId) ||
    pass.propertyId <= 0 ||
    pass.profileId <= 0 ||
    String(pass.propertyId) !== m[1] ||
    String(pass.profileId) !== m[3]
  ) {
    return { ok: false, reason: "MALFORMED" };
  }

  const expected = Buffer.from(signGatePass(pass, secret), "utf8");
  const presented = Buffer.from(m[5].toLowerCase(), "utf8");
  if (
    expected.length !== presented.length ||
    !crypto.timingSafeEqual(expected, presented)
  ) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }
  return { ok: true, pass };
}
