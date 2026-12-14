import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {}, usersTable: {}, pool: {} }));

const { isAllowedLockApiKeyEnv, readLockApiKey, isHttpUrl } =
  await import("../lock-api-key-env");
const { LockConfig, changedCredentialRoutingKeys } =
  await import("../../routes/hotek-config");

describe("lock apiKeyEnv allowlist", () => {
  afterEach(() => {
    delete process.env.ONITY_TEST_KEY;
    delete process.env.NOT_A_LOCK_VAR;
  });

  it("accepts lock-vendor env var names", () => {
    expect(isAllowedLockApiKeyEnv("ONITY_API_KEY")).toBe(true);
    expect(isAllowedLockApiKeyEnv("HOTEK_KEY_2")).toBe(true);
    expect(isAllowedLockApiKeyEnv("LOCK_VENDOR_TOKEN")).toBe(true);
  });

  it("rejects any other env var name", () => {
    for (const name of [
      "DATABASE_URL",
      "SESSION_SECRET",
      "SMTP_PASS",
      "onity_api_key",
      "ONITY_",
      "ONITY_KEY-1",
      "XONITY_KEY",
      "ONITY_KEY\nDATABASE_URL",
      "",
      undefined,
      42,
    ]) {
      expect(isAllowedLockApiKeyEnv(name)).toBe(false);
    }
  });

  it("reads only allowlisted variables at call time", () => {
    process.env.ONITY_TEST_KEY = "k1";
    process.env.NOT_A_LOCK_VAR = "k2";
    expect(readLockApiKey("ONITY_TEST_KEY")).toBe("k1");
    expect(readLockApiKey("NOT_A_LOCK_VAR")).toBeUndefined();
    expect(readLockApiKey("ONITY_MISSING_VAR")).toBeUndefined();
  });

  it("accepts only http(s) URLs, private hosts included", () => {
    expect(isHttpUrl("http://192.168.1.20:8080/keys")).toBe(true);
    expect(isHttpUrl("https://locks.example/keys")).toBe(true);
    expect(isHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isHttpUrl("ftp://host/x")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
  });
});

describe("LockConfig schema", () => {
  it("rejects a non-lock apiKeyEnv and non-http URLs", () => {
    expect(LockConfig.safeParse({ apiKeyEnv: "DATABASE_URL" }).success).toBe(
      false,
    );
    expect(
      LockConfig.safeParse({ issueUrl: "file:///etc/passwd" }).success,
    ).toBe(false);
  });

  it("keeps valid configs working", () => {
    const r = LockConfig.safeParse({
      mode: "http",
      apiKeyEnv: "ONITY_API_KEY",
      issueUrl: "http://10.0.0.5/keys/issue",
    });
    expect(r.success).toBe(true);
    expect(LockConfig.safeParse({ apiKeyEnv: "" }).success).toBe(true);
  });

  it("detects changes to credential-routing fields", () => {
    expect(
      changedCredentialRoutingKeys(
        { apiKeyEnv: "ONITY_API_KEY", issueUrl: "http://a/x", encoder: "1" },
        { apiKeyEnv: "ONITY_API_KEY", issueUrl: "http://a/x", encoder: "2" },
      ),
    ).toEqual([]);
    expect(
      changedCredentialRoutingKeys(
        { apiKeyEnv: "ONITY_API_KEY", issueUrl: "http://evil/x" },
        { apiKeyEnv: "ONITY_API_KEY", issueUrl: "http://a/x" },
      ),
    ).toEqual(["issueUrl"]);
  });
});
