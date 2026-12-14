/**
 * Gate pass / verify hardening:
 *  - a resident (portal session) only gets their own pass, in their own
 *    property, never looked up in another hotel (profile ids repeat);
 *  - a scanned QR must carry a valid signature, and a signed pass is only
 *    matched in the property it names.
 * No database: withTenant records the properties it is asked for.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

process.env.GATE_SECRET = "gate-test-secret";

const tenantCalls: number[] = [];
let crossPropertyScans = 0;

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  // Every tenant lookup finds nobody: the tests only check where we look.
  const emptyChain: any = {
    from: () => emptyChain,
    where: () => emptyChain,
    orderBy: () => emptyChain,
    limit: async () => [],
  };
  return {
    ...actual,
    withTenant: async (propertyId: number, cb: (db: any) => unknown) => {
      tenantCalls.push(propertyId);
      return cb({ select: () => emptyChain });
    },
    db: {
      execute: async () => {
        crossPropertyScans++;
        return { rows: [{ id: 7 }, { id: 8 }, { id: 9 }] };
      },
      select: () => emptyChain,
    },
  };
});

vi.mock("../../middlewares/permissions.js", () => ({
  requirePermission: () => (req: any, _res: any, next: any) => {
    req.authUser = { isSystemAdmin: false, propertyIds: [7, 8] };
    next();
  },
  requireAnyPermission: () => (_req: any, _res: any, next: any) => next(),
  loadAuthUser: async () => null,
  hasPermission: () => true,
}));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));
vi.mock("../../lib/activity-logger.js", () => ({ logActivity: vi.fn() }));
vi.mock("../portal-auth/shared.js", () => ({
  portalSession: (req: any) => req.session?.portal,
  assertPortalAccess: async () => true,
}));

describe("gate pass scope and QR signatures", () => {
  let server: Server;
  let base: string;
  let buildGatePassPayload: typeof import("../../lib/gate-pass-signature.js").buildGatePassPayload;

  beforeAll(async () => {
    ({ buildGatePassPayload } =
      await import("../../lib/gate-pass-signature.js"));
    const { default: router } = await import("../gate.js");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const portal = req.headers["x-test-portal"]
        ? {
            profileDbId: 42,
            profileId: "E42",
            propertyId: 7,
            fullName: "Test Resident",
          }
        : undefined;
      (req as any).session = { portal };
      next();
    });
    app.use("/api", router);
    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    tenantCalls.length = 0;
    crossPropertyScans = 0;
  });

  const asResident = { "x-test-portal": "1" };

  it("a resident can't name another property", async () => {
    const res = await fetch(`${base}/api/gate/pass/me?propertyId=9`, {
      headers: asResident,
    });
    expect(res.status).toBe(403);
    expect(tenantCalls).toEqual([]);
  });

  it("a resident can't ask for another profile's pass", async () => {
    const res = await fetch(`${base}/api/gate/pass/43`, {
      headers: asResident,
    });
    expect(res.status).toBe(403);
    expect(tenantCalls).toEqual([]);
  });

  it("a resident's own pass is looked up only in their own property", async () => {
    const res = await fetch(`${base}/api/gate/pass/42?propertyId=7`, {
      headers: asResident,
    });
    expect(res.status).toBe(404); // the fake db has nobody
    expect(tenantCalls).toEqual([7]);
    expect(crossPropertyScans).toBe(0);
  });

  const verify = (body: unknown) =>
    fetch(`${base}/api/gate/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("refuses an unsigned or forged QR before any lookup", async () => {
    for (const qrPayload of [
      "SUNRISE:GATE:P7:EE42:PID42:R101",
      "SUNRISE:GATE:P7:EE42:PID42:R101:SIG0123456789abcdef",
      "SUNRISE_RESIDENT:E42:101:Someone",
    ]) {
      const res = await verify({ qrPayload });
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.verdict).toBe("DENIED");
      expect([
        "INVALID_QR",
        "INVALID_QR_SIGNATURE",
        "LEGACY_QR_REJECTED",
      ]).toContain(body.statusCode);
    }
    expect(tenantCalls).toEqual([]);
  });

  it("matches a signed pass only in the property it names", async () => {
    const { payload } = buildGatePassPayload(
      { profileId: 42, employeeId: "E42", propertyId: 8, roomNumber: "101" },
      "gate-test-secret",
    );
    const res = await verify({ qrPayload: payload, propertyId: 7 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).statusCode).toBe("RESIDENT_NOT_FOUND");
    expect(tenantCalls).toEqual([8]);
    expect(crossPropertyScans).toBe(0);
  });

  it("a signed pass for a hotel outside the operator's scope resolves to nobody", async () => {
    const { payload } = buildGatePassPayload(
      { profileId: 42, employeeId: "E42", propertyId: 9, roomNumber: "101" },
      "gate-test-secret",
    );
    const res = await verify({ qrPayload: payload });
    expect(((await res.json()) as any).statusCode).toBe("RESIDENT_NOT_FOUND");
    expect(tenantCalls).toEqual([]);
    expect(crossPropertyScans).toBe(0);
  });
});
