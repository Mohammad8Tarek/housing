/**
 * Moving a resident between hotels (POST /assignments and
 * POST /assignments/:id/transfer) over HTTP against a throwaway Postgres
 * database: document dates, coming back to an old hotel, and who is notified.
 * Self-skips unless PROPERTY_BACKUP_TEST_DATABASE_URL is set (CI sets it).
 * Never point it at production.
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
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pass = () => (_req: any, _res: any, next: any) => next();
vi.mock("../../middlewares/permissions.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requirePermission: pass,
  requireAnyPermission: pass,
  hasPermission: () => true,
}));
vi.mock("../../lib/activity-logger.js", () => ({ logActivity: vi.fn() }));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));
vi.mock("../../lib/whatsapp-engine.js", () => ({
  sendCheckInWhatsAppNotification: async () => {},
  sendWelcomeWhatsAppForAssignment: async () => {},
}));
const pushed: { places: any[]; payload: any }[] = [];
vi.mock("../push-notifications.js", () => ({
  sendPushToPerson: async (places: any[], payload: any) => {
    pushed.push({ places, payload });
  },
  sendPushToProfiles: async (
    propertyId: number,
    [profileId]: number[],
    payload: any,
  ) => {
    pushed.push({ places: [{ propertyId, profileId }], payload });
  },
}));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);
const SCHEMA = { 1: "hotel_a", 2: "hotel_b" } as const;
type Hotel = keyof typeof SCHEMA;

describe.skipIf(!ADMIN_URL)("moving between hotels", () => {
  let server: Server;
  let base: string;
  let admin: any;
  let db: any;
  let dbName: string;
  /** Hotels the signed-in user works in; empty = all. */
  let userHotels: number[] = [];

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  const post = async (url: string, body: Record<string, unknown>) => {
    const r = await fetch(`${base}/api${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  const addProfile = async (
    hotel: Hotel,
    code: string,
    status: string,
    over: Record<string, unknown> = {},
  ): Promise<number> => {
    const row: Record<string, unknown> = {
      profile_id: code,
      national_id: `N-${code}`,
      first_name: "Test",
      last_name: code,
      hire_date: "2025-01-01",
      company_name: "",
      status,
      ...over,
    };
    const cols = Object.keys(row);
    const [{ id }] = await q(
      `INSERT INTO ${SCHEMA[hotel]}.profiles (${cols.join(", ")})
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      Object.values(row),
    );
    return id;
  };
  const profile = async (hotel: Hotel, code: string) =>
    (
      await q(`SELECT * FROM ${SCHEMA[hotel]}.profiles WHERE profile_id = $1`, [
        code,
      ])
    )[0];
  const addAccount = (
    hotel: Hotel,
    code: string,
    passwordHash: string,
    isActive = true,
  ) =>
    q(
      `INSERT INTO ${SCHEMA[hotel]}.profile_portal_accounts
         (profile_id, password_hash, must_change_password, is_active)
       VALUES ($1, $2, false, $3)`,
      [code, passwordHash, isActive],
    );
  const account = async (hotel: Hotel, code: string) =>
    (
      await q(
        `SELECT password_hash, must_change_password, is_active
           FROM ${SCHEMA[hotel]}.profile_portal_accounts WHERE profile_id = $1`,
        [code],
      )
    )[0];
  let nextRoom = 1;
  const house = (
    propertyId: Hotel,
    profileId: number,
    over: Record<string, unknown> = {},
  ) =>
    post("/assignments", {
      propertyId,
      profileId,
      roomId: nextRoom++,
      bedNumber: 1,
      checkInDate: new Date().toISOString(),
      ...over,
    });

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    admin = await connect(ADMIN_URL!);
    dbName = `hotel_move_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties (id serial PRIMARY KEY, name text, schema_name text);
             INSERT INTO public.properties (name, schema_name)
               VALUES ('Hotel A', 'hotel_a'), ('Hotel B', 'hotel_b');
             CREATE SCHEMA hotel_a;
             CREATE SCHEMA hotel_b;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
    for (const schema of Object.values(SCHEMA)) {
      await q(
        `INSERT INTO ${schema}.rooms (room_number, capacity) SELECT 'R' || g, 2 FROM generate_series(1, 40) g`,
      );
      // Housing policy is not what is tested here: warnings only.
      await q(`DELETE FROM ${schema}.settings`);
      await q(
        `INSERT INTO ${schema}.settings (policy_require_exception_approval) VALUES (false)`,
      );
    }

    const { default: createRouter } = await import("../assignments/create.js");
    const { default: transferRouter } =
      await import("../assignments/transfer.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.session = { userId: 1, username: "t" };
      req.authUser = { id: 1, username: "t", propertyIds: userHotels };
      next();
    });
    app.use("/api", createRouter, transferRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  beforeEach(() => {
    pushed.length = 0;
    userHotels = [];
  });

  afterAll(async () => {
    server?.close();
    await db?.end().catch(() => {});
    if (admin) {
      await admin
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
      await admin.end().catch(() => {});
    }
  });

  it("In-House move: takes the document dates along and tells the resident", async () => {
    const id = await addProfile(1, "M1", "UNASSIGNED", {
      id_expiry_date: "2027-03-01",
      passport_expiry_date: "2028-04-02",
      open_contract: true,
      section: "Pastry",
      contract_type: "Yearly",
      contract_start_date: "2026-01-01",
      marital_status: "MARRIED",
    });
    const stay = await house(1, id);
    expect(stay.status).toBe(201);
    pushed.length = 0;

    const moved = await post(`/assignments/${stay.body.id}/transfer`, {
      propertyId: 1,
      targetPropertyId: 2,
      newRoomId: 30,
      newBedNumber: 2,
      transferDate: new Date().toISOString(),
    });
    expect(moved.body).toMatchObject({ propertyId: 2, roomId: 30 });
    expect(moved.status).toBe(200);
    const there = await profile(2, "M1");
    expect(there).toMatchObject({
      status: "ACTIVE",
      id_expiry_date: "2027-03-01",
      passport_expiry_date: "2028-04-02",
      open_contract: true,
      contract_end_date: null,
      section: "Pastry",
      contract_type: "Yearly",
      contract_start_date: "2026-01-01",
      marital_status: "MARRIED",
    });
    expect((await profile(1, "M1")).status).toBe("TRANSFERRED");
    expect(pushed).toHaveLength(1);
    expect(pushed[0].places).toEqual([
      { propertyId: 1, profileId: id },
      { propertyId: 2, profileId: there.id },
    ]);
    expect(pushed[0].payload.bodyAr).toBe(
      "سكنك الجديد: Hotel B، غرفة R30، سرير 2.",
    );
  });

  it("houses someone who came back, picked by the old profile", async () => {
    const old = await addProfile(1, "B1", "TRANSFERRED", {
      id_expiry_date: "2026-01-01",
      contract_end_date: "2026-02-01",
    });
    const other = await addProfile(2, "B1", "LEFT", {
      id_expiry_date: "2030-01-01",
      contract_end_date: "2031-02-01",
    });
    const r = await house(1, old);
    expect(r.body).toMatchObject({ propertyId: 1, profileId: old });
    expect(r.status).toBe(201);
    expect(await profile(1, "B1")).toMatchObject({
      status: "ACTIVE",
      id_expiry_date: "2030-01-01",
      contract_end_date: "2031-02-01",
    });
    expect((await profile(2, "B1")).status).toBe("TRANSFERRED");
    expect(pushed).toHaveLength(1);
    expect(pushed[0].places[0]).toEqual({ propertyId: 2, profileId: other });
    expect(pushed[0].payload.bodyAr).toContain("Hotel A");
  });

  it("leaves the other hotel's profile alone for a user who can't reach it", async () => {
    userHotels = [1];
    const old = await addProfile(1, "B2", "TRANSFERRED");
    await addProfile(2, "B2", "LEFT");
    expect((await house(1, old)).status).toBe(201);
    expect((await profile(1, "B2")).status).toBe("ACTIVE");
    expect((await profile(2, "B2")).status).toBe("LEFT");
  });

  it("sends the user to the other hotel's profile when it is still in use", async () => {
    const old = await addProfile(1, "B3", "TRANSFERRED");
    const other = await addProfile(2, "B3", "UNASSIGNED");
    const r = await house(1, old);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PROFILE_IN_OTHER_PROPERTY");
    expect(r.body.error).toContain("Hotel B");
    expect((await profile(1, "B3")).status).toBe("TRANSFERRED");

    const picked = await house(1, other, { sourcePropertyId: 2 });
    expect(picked.body).toMatchObject({ propertyId: 1, profileId: old });
    expect(picked.status).toBe(201);
    expect((await profile(1, "B3")).status).toBe("ACTIVE");
  });

  it("still refuses someone who left the company", async () => {
    const old = await addProfile(1, "B4", "TRANSFERRED");
    const other = await addProfile(2, "B4", "DEPARTED");
    const byOld = await house(1, old);
    expect(byOld.status).toBe(409);
    expect(byOld.body.code).toBe("PROFILE_NOT_ELIGIBLE");
    const byOther = await house(1, other, { sourcePropertyId: 2 });
    expect(byOther.status).toBe(409);
    expect(byOther.body.code).toBe("PROFILE_NOT_ELIGIBLE");
    expect((await profile(1, "B4")).status).toBe("TRANSFERRED");
  });

  it("changes no status when the placement itself is refused", async () => {
    const old = await addProfile(1, "B5", "TRANSFERRED");
    await addProfile(2, "B5", "LEFT");
    expect((await house(1, old, { roomId: 9999 })).status).toBe(404);
    expect((await profile(1, "B5")).status).toBe("TRANSFERRED");
    expect((await profile(2, "B5")).status).toBe("LEFT");
    expect(pushed).toHaveLength(0);
  });

  describe("the resident's portal account", () => {
    const moveTo2 = async (id: number, roomId: number, body = {}) => {
      const stay = await house(1, id);
      expect(stay.status).toBe(201);
      const moved = await post(`/assignments/${stay.body.id}/transfer`, {
        propertyId: 1,
        targetPropertyId: 2,
        newRoomId: roomId,
        newBedNumber: 1,
        transferDate: new Date().toISOString(),
        ...body,
      });
      expect(moved.status).toBe(200);
    };

    it("goes to the new hotel with the same password", async () => {
      const id = await addProfile(1, "P1", "UNASSIGNED");
      await addAccount(1, "P1", "hash-1");
      await moveTo2(id, 31);
      expect(await account(2, "P1")).toEqual({
        password_hash: "hash-1",
        must_change_password: false,
        is_active: true,
      });
      expect((await account(1, "P1")).is_active).toBe(false);
    });

    it("comes back, with a password changed in the other hotel", async () => {
      const old = await addProfile(1, "P2", "TRANSFERRED");
      await addProfile(2, "P2", "LEFT");
      await addAccount(1, "P2", "old-hash", false);
      await addAccount(2, "P2", "new-hash");
      expect((await house(1, old)).status).toBe(201);
      expect(await account(1, "P2")).toMatchObject({
        password_hash: "new-hash",
        is_active: true,
      });
      expect((await account(2, "P2")).is_active).toBe(false);
    });

    it("comes back too when the user can't reach the other hotel", async () => {
      userHotels = [1];
      const old = await addProfile(1, "P3", "TRANSFERRED");
      await addProfile(2, "P3", "LEFT");
      await addAccount(1, "P3", "old-hash", false);
      await addAccount(2, "P3", "new-hash");
      expect((await house(1, old)).status).toBe(201);
      expect(await account(1, "P3")).toMatchObject({
        password_hash: "new-hash",
        is_active: true,
      });
      expect((await account(2, "P3")).is_active).toBe(true);
    });

    it("stays off when the old hotel had switched it off", async () => {
      const id = await addProfile(1, "P4", "UNASSIGNED");
      await addAccount(1, "P4", "hash-4", false);
      await moveTo2(id, 32);
      expect(await account(2, "P4")).toBeUndefined();
    });

    it("keeps working in both hotels when the old profile stays in use", async () => {
      const id = await addProfile(1, "P5", "UNASSIGNED");
      await addAccount(1, "P5", "hash-5");
      await moveTo2(id, 33, { archiveSourceProfile: false });
      expect((await account(1, "P5")).is_active).toBe(true);
      expect((await account(2, "P5")).is_active).toBe(true);
    });

    it("is not touched by a refused placement", async () => {
      const old = await addProfile(1, "P6", "TRANSFERRED");
      await addProfile(2, "P6", "LEFT");
      await addAccount(2, "P6", "hash-6");
      expect((await house(1, old, { roomId: 9999 })).status).toBe(404);
      expect(await account(1, "P6")).toBeUndefined();
      expect((await account(2, "P6")).is_active).toBe(true);
    });
  });
});
