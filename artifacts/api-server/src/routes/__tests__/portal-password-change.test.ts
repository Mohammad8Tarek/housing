/**
 * Mandatory portal password change.
 *
 * While the resident's account has mustChangePassword = true, every portal
 * endpoint except change-password / first-login-reset / me / logout answers
 * 403 PASSWORD_CHANGE_REQUIRED, and first-login-reset needs the current
 * password. No database: the tenant db is a fake backed by `state`.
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
import bcrypt from "bcryptjs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const state: {
  profile: Record<string, unknown> | null;
  account: Record<string, unknown> | null;
  updates: Array<Record<string, unknown>>;
} = { profile: null, account: null, updates: [] };

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  const rowsFor = (table: unknown) =>
    table === actual.profilePortalAccountsTable
      ? state.account
        ? [state.account]
        : []
      : state.profile
        ? [state.profile]
        : [];
  const fakeDb = {
    select: () => ({
      from: (table: unknown) => {
        const rows = () => Promise.resolve(rowsFor(table));
        const limited = { limit: rows };
        return {
          where: () => ({ ...limited, orderBy: () => limited }),
        };
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push(values);
          if (state.account) Object.assign(state.account, values);
        },
      }),
    }),
  };
  return {
    ...actual,
    withTenant: async (_propertyId: number, cb: (db: any) => unknown) =>
      cb(fakeDb),
  };
});

vi.mock("../../lib/activity-logger.js", () => ({
  logActivity: vi.fn(async () => {}),
}));

const CURRENT = "Temp-Pass-1";

describe("mandatory portal password change", () => {
  let server: Server;
  let base: string;
  let sessionPortal: Record<string, unknown>;

  beforeAll(async () => {
    const { default: sessionRouter } =
      await import("../portal-auth/session.js");
    const { requirePortalAuth } = await import("../portal-auth/shared.js");
    const { portalPasswordChangeGate } =
      await import("../../lib/portal-password-gate.js");

    const app = express();
    app.use(express.json());
    // Stand-in for express-session: one resident's portal session.
    app.use((req, _res, next) => {
      (req as any).session = {
        portal: sessionPortal,
        destroy: (cb?: () => void) => cb?.(),
        save: (cb?: () => void) => cb?.(),
      };
      next();
    });
    app.use("/api", portalPasswordChangeGate);
    app.use("/api/portal-auth", sessionRouter);
    app.get("/api/portal-data/my-room", requirePortalAuth, (_req, res) => {
      res.json({ success: true, room: "B-204" });
    });
    app.get("/api/portal-chat/unguarded", (_req, res) => {
      res.json({ success: true });
    });

    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    sessionPortal = {
      profileDbId: 42,
      profileId: "E42",
      propertyId: 7,
      fullName: "Test Resident",
    };
    state.profile = {
      id: 42,
      profileId: "E42",
      status: "ACTIVE",
      firstName: "Test",
      lastName: "Resident",
    };
    state.account = {
      id: 1,
      profileId: "E42",
      isActive: true,
      mustChangePassword: true,
      passwordHash: await bcrypt.hash(CURRENT, 4),
    };
    state.updates = [];
  });

  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("blocks portal data routes with PASSWORD_CHANGE_REQUIRED (read from the account)", async () => {
    const res = await fetch(`${base}/api/portal-data/my-room`);
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).code).toBe("PASSWORD_CHANGE_REQUIRED");
    // The session now carries the flag for the global /api gate.
    expect(sessionPortal.mustChangePassword).toBe(true);
  });

  it("the global gate blocks a route that forgot requirePortalAuth", async () => {
    sessionPortal.mustChangePassword = true;
    const res = await fetch(`${base}/api/portal-chat/unguarded`);
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).code).toBe("PASSWORD_CHANGE_REQUIRED");
  });

  it("still serves session info and logout", async () => {
    const me = await fetch(`${base}/api/portal-auth/me`);
    expect(me.status).toBe(200);
    expect(((await me.json()) as any).mustChangePassword).toBe(true);
    expect((await post("/api/portal-auth/logout", {})).status).toBe(200);
  });

  it("lets everything through once the flag is clear", async () => {
    state.account!.mustChangePassword = false;
    const res = await fetch(`${base}/api/portal-data/my-room`);
    expect(res.status).toBe(200);
    expect(sessionPortal.mustChangePassword).not.toBe(true);
  });

  it("ends a session left in the old hotel once the account moved", async () => {
    state.account!.mustChangePassword = false;
    state.profile!.status = "TRANSFERRED";
    // Moved before accounts followed: the old one still works.
    expect((await fetch(`${base}/api/portal-data/my-room`)).status).toBe(200);
    state.account!.isActive = false;
    const res = await fetch(`${base}/api/portal-data/my-room`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).code).toBe("MOVED_TO_OTHER_HOTEL");
  });

  it("first-login-reset requires the current password", async () => {
    const res = await post("/api/portal-auth/first-login-reset", {
      newPassword: "Brand-New-1",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("CURRENT_PASSWORD_REQUIRED");
    expect(state.updates).toHaveLength(0);
  });

  it("first-login-reset rejects a wrong current password", async () => {
    const res = await post("/api/portal-auth/first-login-reset", {
      currentPassword: "wrong",
      newPassword: "Brand-New-1",
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).code).toBe("INVALID_CURRENT_PASSWORD");
    expect(state.updates).toHaveLength(0);
  });

  it("first-login-reset rejects reusing the current password", async () => {
    const res = await post("/api/portal-auth/first-login-reset", {
      currentPassword: CURRENT,
      newPassword: CURRENT,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("PASSWORD_REUSED");
    expect(state.updates).toHaveLength(0);
  });

  it("first-login-reset with the current password clears the requirement", async () => {
    const res = await post("/api/portal-auth/first-login-reset", {
      currentPassword: CURRENT,
      newPassword: "Brand-New-1",
      confirmPassword: "Brand-New-1",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].mustChangePassword).toBe(false);
    expect(
      await bcrypt.compare(
        "Brand-New-1",
        String(state.updates[0].passwordHash),
      ),
    ).toBe(true);
    expect(sessionPortal.mustChangePassword).toBe(false);

    const after = await fetch(`${base}/api/portal-data/my-room`);
    expect(after.status).toBe(200);
  });
  it("first-login-reset without the current password is refused once the login grace has passed", async () => {
    sessionPortal.passwordVerifiedAt = Date.now() - 16 * 60 * 1000;
    const res = await post("/api/portal-auth/first-login-reset", {
      newPassword: "Brand-New-1",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("CURRENT_PASSWORD_REQUIRED");
    expect(state.updates).toHaveLength(0);
  });

  it("first-login-reset right after login works without the current password (older app builds)", async () => {
    sessionPortal.passwordVerifiedAt = Date.now() - 60 * 1000;
    const res = await post("/api/portal-auth/first-login-reset", {
      newPassword: "Brand-New-1",
      confirmPassword: "Brand-New-1",
    });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].mustChangePassword).toBe(false);
  });

  it("first-login-reset in the grace window still refuses the same password", async () => {
    sessionPortal.passwordVerifiedAt = Date.now();
    const res = await post("/api/portal-auth/first-login-reset", {
      newPassword: CURRENT,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("PASSWORD_REUSED");
    expect(state.updates).toHaveLength(0);
  });
});
