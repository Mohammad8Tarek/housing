import { describe, expect, it } from "vitest";
import {
  REDACTED,
  isSensitiveKey,
  redactSensitive,
  redactUrlQuery,
} from "../redact-sensitive";

describe("isSensitiveKey", () => {
  it("matches secrets and identifiers in any case or spelling", () => {
    for (const key of [
      "password",
      "newPassword",
      "PASSWORD_HASH",
      "smtpPass",
      "smtp_pass",
      "otp",
      "otpCode",
      "OTP",
      "pin",
      "newPin",
      "pin_code",
      "nationalId",
      "national_id",
      "NationalIDNumber",
      "apiKey",
      "X-Api-Key",
      "accessToken",
      "fcm_token",
      "clientSecret",
      "authorization",
      "Cookie",
      "passportNumber",
      "cardNumber",
      "privateKey",
      "credentials",
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
  });

  it("leaves ordinary fields alone", () => {
    for (const key of [
      "firstName",
      "roomNumber",
      "shipping",
      "spinner",
      "mapping",
      "status",
      "propertyId",
      "photoPath",
      "keyType",
      "bypassReason",
      "description",
    ]) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });
});

describe("redactSensitive", () => {
  it("redacts recursively, including inside arrays", () => {
    const input = {
      name: "A",
      smtpPass: "x",
      nested: { otp: "123456", list: [{ pin: "1", room: "101" }] },
      settings: { SMTP_PASS: "y", nationalId: "z" },
    };
    const out = redactSensitive(input);
    expect(out.name).toBe("A");
    expect(out.smtpPass).toBe(REDACTED);
    expect(out.nested.otp).toBe(REDACTED);
    expect(out.nested.list[0].pin).toBe(REDACTED);
    expect(out.nested.list[0].room).toBe("101");
    expect(out.settings.SMTP_PASS).toBe(REDACTED);
    expect(out.settings.nationalId).toBe(REDACTED);
    // input is not mutated
    expect(input.smtpPass).toBe("x");
  });

  it("does not store subtrees deeper than the limit", () => {
    let deep: any = { token: "t" };
    for (let i = 0; i < 10; i++) deep = { a: deep };
    expect(JSON.stringify(redactSensitive(deep))).not.toContain('"t"');
  });

  it("passes primitives through", () => {
    expect(redactSensitive("s")).toBe("s");
    expect(redactSensitive(null)).toBe(null);
  });
});

describe("redactUrlQuery", () => {
  it("redacts sensitive query values only", () => {
    const out = redactUrlQuery("/api/x?token=abc&page=2");
    expect(out).toContain("page=2");
    expect(out).not.toContain("abc");
    expect(redactUrlQuery("/api/x")).toBe("/api/x");
  });
});
