import { describe, expect, it } from "vitest";
import { standardSecurityHeaders } from "../security-headers";
import { loginAttemptKey } from "../rate-limit";
import {
  EsignRefreshBody,
  HrSyncRunBody,
  SOURCE_ID_RE,
} from "../../validation/schemas";

function headersFor(url: string) {
  const set: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => (set[k] = v) } as any;
  let called = false;
  standardSecurityHeaders({ originalUrl: url } as any, res, () => {
    called = true;
  });
  return { set, called };
}

describe("standard security headers", () => {
  it("sends a deny-all CSP and the usual headers on API replies", () => {
    const { set, called } = headersFor("/api/rooms?x=1");
    expect(called).toBe(true);
    expect(set["Content-Security-Policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    expect(set["X-Content-Type-Options"]).toBe("nosniff");
    expect(set["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(set["Strict-Transport-Security"]).toContain("max-age=");
  });
  it("lets Swagger UI load its own assets", () => {
    const { set } = headersFor("/api/docs/swagger-ui.css");
    expect(set["Content-Security-Policy"]).toContain("default-src 'self'");
  });
});

describe("password recovery rate-limit key", () => {
  it("includes the typed identifier, not just the IP", () => {
    const key = (identifier: string) =>
      loginAttemptKey("forgot_pw", {
        ip: "1.2.3.4",
        body: { identifier },
      } as any);
    expect(key("Admin")).toBe("forgot_pw:1.2.3.4:admin");
    expect(key("a@b.c")).not.toBe(key("admin"));
  });
});

describe("HR / e-signature source ids", () => {
  it("accepts the ids the settings page creates and refuses odd values", () => {
    expect(SOURCE_ID_RE.test("src-1734567890123")).toBe(true);
    expect(SOURCE_ID_RE.test("default")).toBe(true);
    expect(SOURCE_ID_RE.test("a b")).toBe(false);
    expect(SOURCE_ID_RE.test("x".repeat(65))).toBe(false);
    expect(HrSyncRunBody.safeParse({ sourceId: "src-1" }).success).toBe(true);
    expect(EsignRefreshBody.safeParse({ sourceId: "../x" }).success).toBe(
      false,
    );
    expect(EsignRefreshBody.safeParse({ sourceId: 3 }).success).toBe(true);
  });
});
