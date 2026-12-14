import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged: string[] = [];
vi.mock("../logger", () => {
  const rec = (...args: unknown[]) => {
    logged.push(JSON.stringify(args));
  };
  return {
    logger: { info: rec, warn: rec, error: rec, debug: rec },
  };
});

const { sendOtpEmail } = await import("../email-service");

const SMTP_ENV = [
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_USERNAME",
  "SMTP_PASS",
  "SMTP_PASSWORD",
];

describe("sendOtpEmail without SMTP", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    logged.length = 0;
    for (const k of [...SMTP_ENV, "NODE_ENV"]) saved[k] = process.env[k];
    for (const k of SMTP_ENV) delete process.env[k];
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("fails in production and never logs the code", async () => {
    process.env.NODE_ENV = "production";
    const r = await sendOtpEmail({
      toEmail: "a@example.com",
      recipientName: "a",
      otpCode: "918273",
    });
    expect(r.success).toBe(false);
    expect(logged.join("\n")).not.toContain("918273");
  });

  it("does not log the code outside production either", async () => {
    process.env.NODE_ENV = "development";
    const r = await sendOtpEmail({
      toEmail: "a@example.com",
      recipientName: "a",
      otpCode: "564738",
    });
    expect(r.success).toBe(true);
    expect(logged.join("\n")).not.toContain("564738");
  });
});
