import { describe, expect, it, vi } from "vitest";

// audit-log.ts imports the logger only to write rows; the skip logic is pure.
vi.mock("../../lib/activity-logger.js", () => ({
  logActivity: vi.fn(),
  AUDIT_SELF_LOGGED: "__sunriseAuditSelfLogged",
}));

const { shouldSkipAuditLog, compactResponsePayload, MAX_AUDIT_RESPONSE_CHARS } =
  await import("../audit-log");

describe("shouldSkipAuditLog", () => {
  it("skips read-only POST endpoints (reports, previews, look-ups)", () => {
    for (const url of [
      "/api/reports/custom/query",
      "/api/reports/custom/query?propertyId=1",
      "/api/whatsapp/broadcast/preview",
      "/api/gate/verify",
      "/api/portal-chat/conversations/12/typing",
      "/api/encoder/read-card",
      "/api/hr-link/read",
      "/api/hr-link/bridge/result",
    ]) {
      expect(shouldSkipAuditLog("POST", url), url).toBe(true);
    }
  });

  it("keeps logging real writes, including ones next to a read-only route", () => {
    for (const url of [
      "/api/reports/custom/templates",
      "/api/reports/custom/query-saved",
      "/api/whatsapp/broadcast/send",
      "/api/gate/log",
      "/api/hr-link/apply",
      "/api/hr-link/key",
      "/api/portal-chat/conversations/12/messages",
      "/api/jobs/export",
      "/api/reservations",
      "/api/assignments/5/checkout",
    ]) {
      expect(shouldSkipAuditLog("POST", url), url).toBe(false);
    }
  });

  it("logs PUT/PATCH/DELETE on the same paths (only POST reads are skipped)", () => {
    expect(shouldSkipAuditLog("PUT", "/api/reports/custom/templates/3")).toBe(
      false,
    );
    expect(
      shouldSkipAuditLog("DELETE", "/api/reports/custom/templates/3"),
    ).toBe(false);
  });

  it("never logs non-mutating methods and keeps the existing skip list", () => {
    expect(shouldSkipAuditLog("GET", "/api/reports/rows/occupancy")).toBe(true);
    expect(shouldSkipAuditLog("POST", "/api/auth/login")).toBe(true);
    expect(shouldSkipAuditLog("POST", "/api/notifications/read-all")).toBe(
      true,
    );
  });
});

describe("compactResponsePayload", () => {
  it("keeps a small response as is", () => {
    const body = { id: 7, roomNumber: "101", status: "available" };
    expect(compactResponsePayload(body)).toEqual(body);
  });

  it("replaces a large list response with a summary", () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      id: i,
      guestName: `Guest ${i}`,
      room: `R${i}`,
    }));
    const out = compactResponsePayload({ success: true, data: rows }) as any;
    expect(out.omitted).toBe(true);
    expect(out.reason).toBe("too_large");
    expect(out.sizeChars).toBeGreaterThan(MAX_AUDIT_RESPONSE_CHARS);
    expect(out.keys).toEqual(["success", "data"]);
    expect(JSON.stringify(out)).not.toContain("Guest 1");

    const arr = compactResponsePayload(rows) as any;
    expect(arr.itemCount).toBe(500);
    expect(JSON.stringify(arr)).not.toContain("Guest");
  });

  it("keeps the id of a large single-record response", () => {
    const out = compactResponsePayload({
      id: 42,
      notes: "x".repeat(MAX_AUDIT_RESPONSE_CHARS + 10),
    }) as any;
    expect(out.omitted).toBe(true);
    expect(out.id).toBe(42);
  });
});
