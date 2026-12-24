/**
 * The bed waiting list over HTTP against a throwaway Postgres database: add
 * someone, free a bed, get the alert, house them.
 * Self-skips unless PROPERTY_BACKUP_TEST_DATABASE_URL is set (CI sets it).
 * Never point it at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const admin = { id: 1, username: "t", roles: ["super_admin"] };
let authUser: any = { ...admin, isSystemAdmin: true, permissions: [] };
vi.mock("../../middlewares/permissions.js", async (importOriginal) => {
  const pass = (req: any, _res: any, next: any) => {
    req.authUser = authUser;
    next();
  };
  return {
    ...(await importOriginal<object>()),
    requireAuth: pass,
    requirePermission: () => pass,
    requireAnyPermission: () => pass,
  };
});
vi.mock("../../lib/activity-logger.js", () => ({
  logActivity: vi.fn(async () => {}),
}));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

describe.skipIf(!ADMIN_URL)("bed waiting list", () => {
  let server: Server;
  let base: string;
  let adminDb: any;
  let db: any;
  let dbName: string;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(`${base}/api${url}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  const person = async (
    code: string,
    over: { gender?: string; status?: string; schema?: string } = {},
  ): Promise<number> => {
    const [row] = await q(
      `INSERT INTO ${over.schema ?? "taal_housing"}.profiles
         (profile_id, first_name, last_name, national_id, hire_date, level,
          gender, department, status)
       VALUES ($1, $1, 'X', $1, '2020-01-01', '4', $2, 'Kitchen', $3)
       RETURNING id`,
      [code, over.gender ?? "M", over.status ?? "UNASSIGNED"],
    );
    return row.id;
  };
  const house = async (
    profileId: number,
    roomId: number,
    bed: number,
  ): Promise<number> => {
    const [row] = await q(
      `INSERT INTO taal_housing.assignments
         (profile_id, room_id, bed_number, check_in_date, status, notes)
       VALUES ($1, $2, $3, '2026-01-01', 'ACTIVE', '') RETURNING id`,
      [profileId, roomId, bed],
    );
    await q(
      `UPDATE taal_housing.rooms
          SET current_occupancy = current_occupancy + 1, status = 'occupied'
        WHERE id = $1`,
      [roomId],
    );
    return row.id;
  };
  const add = (profileId: number, propertyId = 1) =>
    call("POST", "/bed-waiting-list", { propertyId, profileId, notes: "n" });
  const list = async (query = "propertyId=1") =>
    (await call("GET", `/bed-waiting-list?${query}`)).body;
  const alerts = async (propertyId: number | string = 1) =>
    (
      await call("GET", `/notifications?propertyId=${propertyId}`)
    ).body.notifications.filter((n: any) => n.type === "WAITING_BED_READY");

  let roomId: number;
  let leavingStay: number;
  let first: number;

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    adminDb = await connect(ADMIN_URL!);
    dbName = `bed_wait_${randomBytes(4).toString("hex")}`;
    await adminDb.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties
               (id serial PRIMARY KEY, name text, display_name text,
                status text DEFAULT 'active', schema_name text);
             INSERT INTO public.properties (name, schema_name)
             VALUES ('Taal', 'taal_housing'), ('Waha', 'el_waha_new');
             CREATE SCHEMA taal_housing;
             CREATE SCHEMA el_waha_new;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
    for (const schema of ["taal_housing", "el_waha_new"]) {
      await q(`DELETE FROM ${schema}.settings`);
      await q(`INSERT INTO ${schema}.settings DEFAULT VALUES`);
    }

    // One room of four beds, full.
    [{ id: roomId }] = await q(
      `INSERT INTO taal_housing.rooms (room_number, capacity, gender, status)
       VALUES ('203', 4, 'M', 'available') RETURNING id`,
    );
    for (const bed of [1, 2, 4])
      await house(await person(`IN${bed}`), roomId, bed);
    leavingStay = await house(await person("LEAVING"), roomId, 3);

    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.session = { userId: 1, username: "t" };
      next();
    });
    app.use("/api", (await import("../bed-waiting-list.js")).default);
    app.use("/api", (await import("../notifications.js")).default);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server?.close();
    const { pool } = await import("@workspace/db");
    await pool.end().catch(() => {});
    await db?.end().catch(() => {});
    if (adminDb) {
      await adminDb
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
      await adminDb.end().catch(() => {});
    }
  });

  it("adds people in order, with no alert while every bed is taken", async () => {
    first = await person("W1");
    const r = await add(first);
    expect(r.body).toMatchObject({ match: null, block: null });
    expect(r.status).toBe(201);
    expect((await add(await person("W2"))).status).toBe(201);

    const l = await list();
    expect(l.data.map((x: any) => x.profileCode)).toEqual(["W1", "W2"]);
    expect(l.data[0]).toMatchObject({
      propertyId: 1,
      createdBy: "t",
      notes: "n",
      match: null,
    });
    expect(l.data[0]).not.toHaveProperty("nationalId");
    expect(l.readyCount).toBe(0);
    expect(await alerts()).toEqual([]);
  });

  it("refuses someone already waiting, housed here or elsewhere, or gone", async () => {
    expect((await add(first)).body.code).toBe("ALREADY_WAITING");
    const [{ profile_id: housed }] = await q(
      "SELECT profile_id FROM taal_housing.assignments WHERE id = $1",
      [leavingStay],
    );
    expect((await add(housed)).body.code).toBe("PROFILE_ALREADY_ASSIGNED");
    const gone = await person("GONE", { status: "DEPARTED" });
    expect((await add(gone)).body.code).toBe("PROFILE_NOT_ELIGIBLE");
    expect((await add(999999)).status).toBe(404);
    // Same staff code, with a bed in the first hotel.
    const twin = await person("LEAVING", { schema: "el_waha_new" });
    expect((await add(twin, 2)).body.code).toBe(
      "ACTIVE_STAY_IN_OTHER_PROPERTY",
    );
  });

  it("alerts for the first person as soon as a check-out frees the bed", async () => {
    const { withTenant } = await import("@workspace/db");
    const { checkoutStayInTx } = await import("../../lib/stay-checkout.js");
    const out = await withTenant(1, (tenantDb) =>
      checkoutStayInTx(tenantDb, {
        assignmentId: leavingStay,
        checkOutDate: "2026-12-24",
        reason: "test",
      }),
    );
    expect(out.ok).toBe(true);

    const a = await alerts();
    expect(a).toHaveLength(1);
    expect(a[0].descriptionAr).toContain("غرفة 203 سرير 3");
    expect(a[0].descriptionAr).toContain("W1");
    expect(a[0].descriptionAr).toContain("محتاجة تنظيف");
    const l = await list();
    expect(l.readyCount).toBe(1);
    expect(l.data[0].match).toMatchObject({ roomId, bedNumber: 3 });
    expect(l.data[1].match).toBeNull();
  });

  it("does not count a bed someone has reserved", async () => {
    const [{ id }] = await q(
      `INSERT INTO taal_housing.reservations
         (room_id, first_name, last_name, check_in_date, status, bed_number)
       VALUES ($1, 'R', 'X', '2099-01-01', 'UPCOMING', '3') RETURNING id`,
      [roomId],
    );
    expect(await alerts()).toEqual([]);
    await q(
      "UPDATE taal_housing.reservations SET status = 'CANCELLED' WHERE id = $1",
      [id],
    );
    expect(await alerts()).toHaveLength(1);
  });

  it("covers every hotel in All Properties, but only the user's own", async () => {
    const all = await alerts("all");
    expect(all).toHaveLength(1);
    expect(all[0].titleAr).toContain("Taal");
    expect((await list("propertyId=all")).pagination.total).toBe(2);

    authUser = {
      ...admin,
      roles: ["receptionist"],
      isSystemAdmin: false,
      permissions: ["accommodation.view"],
      propertyId: 2,
      propertyIds: [2],
    };
    expect(await alerts("all")).toEqual([]);
    expect((await list("propertyId=all")).data).toEqual([]);
    authUser = { ...authUser, permissions: [], propertyIds: [1] };
    expect(await alerts(1)).toEqual([]);
    authUser = { ...admin, isSystemAdmin: true, permissions: [] };
  });

  it("ends the wait by itself once the person is housed", async () => {
    await house(first, roomId, 3);
    expect(await alerts()).toEqual([]);
    expect((await list()).data.map((x: any) => x.profileCode)).toEqual(["W2"]);
    const closed = (await list("propertyId=1&status=CLOSED")).data;
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      profileCode: "W1",
      status: "HOUSED",
      housedRoom: "203",
    });
  });

  it("takes someone off the list and keeps the record", async () => {
    const [{ id }] = (await list("propertyId=1&search=w2")).data;
    const url = `/bed-waiting-list/${id}?propertyId=1`;
    expect((await call("DELETE", url)).status).toBe(200);
    expect((await call("DELETE", url)).status).toBe(404);
    expect((await list()).data).toEqual([]);
    const [last] = (await list("propertyId=1&status=CLOSED")).data;
    expect(last).toMatchObject({ status: "CANCELLED", closedBy: "t" });
  });

  it("accepts someone back from another hotel, by the assignment rule", async () => {
    const back = await person("BACK", { status: "TRANSFERRED" });
    const other = await person("BACK", {
      schema: "el_waha_new",
      status: "ACTIVE",
    });
    expect((await add(back)).body.code).toBe("PROFILE_IN_OTHER_PROPERTY");
    const setOther = (status: string) =>
      q("UPDATE el_waha_new.profiles SET status = $1 WHERE id = $2", [
        status,
        other,
      ]);
    // Checked out of the other hotel's housing.
    await setOther("LEFT");
    expect(await add(back)).toMatchObject({
      status: 201,
      body: { block: null },
    });
    expect((await list()).data[0]).toMatchObject({
      profileCode: "BACK",
      block: null,
    });
    await setOther("DEPARTED");
    expect((await list()).data[0].block.en).toContain("left the company");
  });
});
