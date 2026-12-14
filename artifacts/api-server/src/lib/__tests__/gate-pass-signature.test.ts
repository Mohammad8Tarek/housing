/**
 * Gate pass QR signatures: every scan is checked over exactly the signed
 * fields; forged, unsigned, malformed and legacy payloads are refused, and a
 * missing GATE_SECRET in production fails closed.
 */
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildGatePassPayload,
  getGateSecret,
  setStoredGateSecret,
  signGatePass,
  verifyGatePassPayload,
} from "../gate-pass-signature";

const SECRET = "test-gate-secret";
const FIELDS = {
  profileId: 42,
  employeeId: "E1001",
  propertyId: 3,
  roomNumber: "B-204",
};

describe("verifyGatePassPayload", () => {
  it("accepts a pass it signed and returns the signed fields", () => {
    const { payload, signature } = buildGatePassPayload(FIELDS, SECRET);
    expect(payload).toBe(`SUNRISE:GATE:P3:EE1001:PID42:RB-204:SIG${signature}`);
    expect(signature).toMatch(/^[0-9a-f]{16}$/);
    expect(verifyGatePassPayload(payload, SECRET)).toEqual({
      ok: true,
      pass: FIELDS,
    });
    // Scanners may add surrounding whitespace or upper-case the hex.
    expect(verifyGatePassPayload(`  ${payload}\n`, SECRET).ok).toBe(true);
    expect(
      verifyGatePassPayload(
        payload.replace(
          /SIG([0-9a-f]+)$/,
          (_m, h: string) => `SIG${h.toUpperCase()}`,
        ),
        SECRET,
      ).ok,
    ).toBe(true);
  });

  it("keeps the signature format of passes already issued", () => {
    // Same HMAC input and truncation as before the change, so passes that
    // were signed with the configured GATE_SECRET keep working.
    const legacySig = crypto
      .createHmac("sha256", SECRET)
      .update("42:E1001:3:B-204")
      .digest("hex")
      .slice(0, 16);
    expect(signGatePass(FIELDS, SECRET)).toBe(legacySig);
  });

  it("rejects a pass whose signed fields were changed", () => {
    const { payload } = buildGatePassPayload(FIELDS, SECRET);
    const tampered = [
      payload.replace(":PID42:", ":PID43:"),
      payload.replace("P3:", "P4:"),
      payload.replace(":EE1001:", ":EE1002:"),
      payload.replace(":RB-204:", ":RB-205:"),
    ];
    for (const t of tampered) {
      expect(verifyGatePassPayload(t, SECRET)).toEqual({
        ok: false,
        reason: "BAD_SIGNATURE",
      });
    }
  });

  it("rejects a pass signed with another secret (e.g. an old fallback)", () => {
    const { payload } = buildGatePassPayload(FIELDS, "some-other-secret");
    expect(verifyGatePassPayload(payload, SECRET)).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  it("rejects unsigned, malformed and non-canonical payloads", () => {
    for (const p of [
      "SUNRISE:GATE:P3:EE1001:PID42:RB-204",
      "SUNRISE:GATE:P3:EE1001:PID42:RB-204:SIG",
      "SUNRISE:GATE:P3:EE1001:PID42:RB-204:SIGzzzzzzzzzzzzzzzz",
      "SUNRISE:GATE:P3:EE1001:PID42:RB-204:SIG0123456789abcdef00",
      "E1001",
      "",
      "SUNRISE:GATE:P0:EE1001:PID42:RB-204:SIG0123456789abcdef",
    ]) {
      expect(verifyGatePassPayload(p, SECRET)).toEqual({
        ok: false,
        reason: "MALFORMED",
      });
    }
    // "P03" must not stand in for "P3" even with P3's signature.
    const sig = signGatePass(FIELDS, SECRET);
    expect(
      verifyGatePassPayload(
        `SUNRISE:GATE:P03:EE1001:PID42:RB-204:SIG${sig}`,
        SECRET,
      ).ok,
    ).toBe(false);
  });

  it("rejects the legacy unsigned SUNRISE_RESIDENT format", () => {
    expect(
      verifyGatePassPayload("SUNRISE_RESIDENT:E1001:B-204:Someone", SECRET),
    ).toEqual({ ok: false, reason: "LEGACY_UNSIGNED" });
  });

  it("handles a room number containing a colon", () => {
    const fields = { ...FIELDS, roomNumber: "A:12" };
    const { payload } = buildGatePassPayload(fields, SECRET);
    expect(verifyGatePassPayload(payload, SECRET)).toEqual({
      ok: true,
      pass: fields,
    });
  });
});

describe("getGateSecret", () => {
  it("uses the database-stored secret when GATE_SECRET is unset", () => {
    try {
      setStoredGateSecret("stored-secret");
      expect(getGateSecret({ NODE_ENV: "production" } as any)).toBe(
        "stored-secret",
      );
      // GATE_SECRET still wins over the stored one.
      expect(
        getGateSecret({ NODE_ENV: "production", GATE_SECRET: "env" } as any),
      ).toBe("env");
    } finally {
      setStoredGateSecret(null);
    }
    expect(getGateSecret({ NODE_ENV: "production" } as any)).toBeNull();
  });

  it("uses GATE_SECRET when set", () => {
    expect(
      getGateSecret({ GATE_SECRET: "abc", NODE_ENV: "production" } as any),
    ).toBe("abc");
  });

  it("fails closed (null) in production without GATE_SECRET", () => {
    expect(getGateSecret({ NODE_ENV: "production" } as any)).toBeNull();
    expect(
      getGateSecret({ NODE_ENV: "production", GATE_SECRET: "  " } as any),
    ).toBeNull();
  });

  it("uses a random per-boot secret outside production", () => {
    const a = getGateSecret({ NODE_ENV: "development" } as any);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(getGateSecret({ NODE_ENV: "test" } as any)).toBe(a);
  });
});
