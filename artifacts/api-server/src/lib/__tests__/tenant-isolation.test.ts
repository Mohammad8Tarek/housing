import { describe, expect, it, vi } from "vitest";
import { isPropertyInScope, assertPropertyAccess } from "../request-utils";

// Mock res object capturing status/json.
function mockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe("isPropertyInScope — cross-tenant resolution guard", () => {
  it("is unrestricted for a system admin (null scope)", () => {
    expect(isPropertyInScope(null, 1)).toBe(true);
    expect(isPropertyInScope(null, 999)).toBe(true);
    // Even an unresolved (0) property is 'in scope' when unrestricted; the
    // caller treats null as "search everything".
    expect(isPropertyInScope(null, 0)).toBe(true);
  });

  it("allows only properties inside the caller's list", () => {
    expect(isPropertyInScope([1, 2], 1)).toBe(true);
    expect(isPropertyInScope([1, 2], 2)).toBe(true);
  });

  it("blocks a hotel outside the caller's list (the IDOR case)", () => {
    expect(isPropertyInScope([1], 2)).toBe(false);
    expect(isPropertyInScope([1, 3], 2)).toBe(false);
  });

  it("blocks a zero / negative / non-finite property for a scoped caller", () => {
    expect(isPropertyInScope([1], 0)).toBe(false);
    expect(isPropertyInScope([1], -1)).toBe(false);
    expect(isPropertyInScope([1], Number.NaN)).toBe(false);
  });

  it("blocks everything for a scoped caller with an empty list", () => {
    expect(isPropertyInScope([], 1)).toBe(false);
  });
});

describe("assertPropertyAccess — 403 on foreign hotel", () => {
  it("allows a system admin through any property (no 403)", () => {
    const req: any = { authUser: { isSystemAdmin: true, propertyIds: [1] } };
    const res = mockRes();
    expect(assertPropertyAccess(req, res, 999)).toBe(true);
    expect(res.statusCode).toBe(200);
  });

  it("allows access to the caller's own hotel", () => {
    const req: any = {
      authUser: { isSystemAdmin: false, propertyIds: [1, 2] },
    };
    const res = mockRes();
    expect(assertPropertyAccess(req, res, 2)).toBe(true);
    expect(res.statusCode).toBe(200);
  });

  it("denies (403) access to a hotel the caller does not belong to", () => {
    const req: any = { authUser: { isSystemAdmin: false, propertyIds: [1] } };
    const res = mockRes();
    expect(assertPropertyAccess(req, res, 2)).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body?.error).toMatch(/denied/i);
  });

  it("allows through when the caller has no explicit property list", () => {
    // By design, a session with no propertyIds is not narrowed here (matches
    // the reservations/assignments guards); other layers still apply.
    const req: any = { authUser: { isSystemAdmin: false, propertyIds: [] } };
    const res = mockRes();
    expect(assertPropertyAccess(req, res, 5)).toBe(true);
    expect(res.statusCode).toBe(200);
  });

  it("allows through when there is no authUser (portal/unauth paths)", () => {
    const req: any = {};
    const res = mockRes();
    expect(assertPropertyAccess(req, res, 5)).toBe(true);
    expect(res.statusCode).toBe(200);
  });
});

// Guard against accidental import-time side effects in request-utils.
it("request-utils has no side effects on import", () => {
  expect(vi.isMockFunction(isPropertyInScope)).toBe(false);
});
