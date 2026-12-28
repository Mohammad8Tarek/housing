/**
 * The daily cleaning plan over HTTP against a throwaway Postgres database: the
 * supervisor shares the rooms out, the worker finishes them from the portal.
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

// Everything is allowed except what `denied` names, so the permission each
// route asks for is checked too.
let denied: string[] = [];
vi.mock("../../middlewares/permissions.js", async (importOriginal) => {
  const guard =
    (...checks: [string, string][]) =>
    (req: any, res: any, next: any) => {
      req.authUser = { id: 1, isSystemAdmin: true, roles: ["super_admin"] };
      if (checks.every((c) => denied.includes(c.join("."))))
        return res.status(403).json({ error: "denied" });
      next();
    };
  return {
    ...(await importOriginal<object>()),
    requireAuth: guard(["any", "any"]),
    requirePermission: (m: string, a: string) => guard([m, a]),
    requireAnyPermission: (...checks: [string, string][]) => guard(...checks),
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

describe.skipIf(!ADMIN_URL)("daily cleaning plan", () => {
  let server: Server;
  let base: string;
  let adminDb: any;
  let db: any;
  let dbName: string;
  /** Portal user behind /portal requests. */
  let portalUser: { profileDbId: number; propertyId: number };

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const plan = async (query = "") =>
    (await call("GET", `/api/housekeeping-plan?propertyId=1&limit=100${query}`))
      .body;
  const mine = async () => (await call("GET", "/portal/my-cleaning")).body;
  const post = (url: string, body: object, propertyId = 1) =>
    call("POST", `/api/housekeeping-plan/${url}`, { propertyId, ...body });
  const roomStatus = async (roomNumber: string, schema = "taal_housing") =>
    (
      await q(`SELECT status FROM ${schema}.rooms WHERE room_number = $1`, [
        roomNumber,
      ])
    )[0].status;

  const profile = async (code: string, schema = "taal_housing") =>
    (
      await q(
        `INSERT INTO ${schema}.profiles
           (profile_id, first_name, last_name, national_id, hire_date, level,
            gender, department, status)
         VALUES ($1, $1, 'X', $1, '2020-01-01', '4', 'M', 'HK', 'ACTIVE')
         RETURNING id`,
        [code],
      )
    )[0].id as number;
  const worker = async (
    name: string,
    over: {
      specialty?: string;
      status?: string;
      profileId?: number;
      schema?: string;
    } = {},
  ) =>
    (
      await q(
        `INSERT INTO ${over.schema ?? "taal_housing"}.workers
           (name, specialty, status, profile_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [
          name,
          over.specialty ?? "housekeeping",
          over.status ?? "available",
          over.profileId ?? null,
        ],
      )
    )[0].id as number;
  const room = async (
    roomNumber: string,
    status: string,
    occupancy = 0,
    schema = "taal_housing",
  ) =>
    (
      await q(
        `INSERT INTO ${schema}.rooms
           (room_number, capacity, gender, status, current_occupancy)
         VALUES ($1, 2, 'M', $2, $3) RETURNING id`,
        [roomNumber, status, occupancy],
      )
    )[0].id as number;

  const rooms: Record<string, number> = {};
  let ali: number;
  let badr: number;
  let onLeave: number;
  let plumber: number;
  let aliProfile: number;
  let badrProfile: number;

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    adminDb = await connect(ADMIN_URL!);
    dbName = `cleaning_${randomBytes(4).toString("hex")}`;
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

    aliProfile = await profile("ALI");
    badrProfile = await profile("BADR");
    ali = await worker("Ali", { profileId: aliProfile });
    badr = await worker("Badr", { profileId: badrProfile });
    onLeave = await worker("Gone", { status: "on_leave" });
    plumber = await worker("Pipe", { specialty: "plumbing" });
    await q(
      `INSERT INTO taal_housing.profile_portal_accounts
         (profile_id, password_hash, is_active) VALUES ('ALI', 'x', true)`,
    );
    for (const n of ["101", "102", "103", "104"])
      rooms[n] = await room(n, "dirty");
    rooms["105"] = await room("105", "occupied_dirty", 1);
    rooms["106"] = await room("106", "available");
    rooms["107"] = await room("107", "out_of_service");
    // The other hotel has rooms with the same ids.
    for (const n of ["901", "902"]) await room(n, "dirty", 0, "el_waha_new");

    const app = express();
    app.use(express.json());
    app.use("/api", (req: any, _res, next) => {
      req.session = { userId: 1, username: "boss" };
      next();
    });
    app.use("/portal", (req: any, _res, next) => {
      req.session = {
        portal: { ...portalUser, profileId: "ALI", fullName: "Ali X" },
      };
      next();
    });
    app.use("/api", (await import("../housekeeping-plan.js")).default);
    app.use("/api", (await import("../rooms.js")).default);
    app.use("/api", (await import("../workers.js")).default);
    app.use("/portal", (await import("../portal-data/cleaning.js")).default);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    portalUser = { profileDbId: aliProfile, propertyId: 1 };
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

  it("starts with every room that needs cleaning and nobody on it", async () => {
    const p = await plan();
    expect(p.summary).toEqual({
      UNASSIGNED: 5,
      ASSIGNED: 0,
      BLOCKED: 0,
      DONE: 0,
    });
    // Empty rooms first: they can house someone once clean.
    expect(p.data.map((r: any) => r.roomNumber)).toEqual([
      "101",
      "102",
      "103",
      "104",
      "105",
    ]);
    expect(p.data[4].occupied).toBe(true);
    expect(
      p.workers.map((w: any) => [w.name, w.available, w.phoneList]),
    ).toEqual([
      ["Ali", true, "READY"],
      ["Badr", true, "NO_ACCOUNT"],
      ["Gone", false, "NO_PROFILE"],
    ]);
    expect(await mine()).toMatchObject({ isCleaner: true, rooms: [] });
  });

  it("shares the rooms out, only between workers who can take them", async () => {
    for (const bad of [onLeave, plumber, 999999])
      expect((await post("distribute", { workerIds: [ali, bad] })).status).toBe(
        409,
      );
    expect((await plan()).summary.UNASSIGNED).toBe(5);

    const r = await post("distribute", { workerIds: [ali, badr] });
    expect(r.body).toMatchObject({ assigned: 5 });
    expect(r.body.shares.map((s: any) => s.rooms)).toEqual([3, 2]);
    expect((await mine()).rooms.map((x: any) => x.roomNumber)).toEqual([
      "101",
      "102",
      "103",
    ]);
    // Again: nothing left to share, nobody's rooms move.
    expect(
      (await post("distribute", { workerIds: [badr] })).body.assigned,
    ).toBe(0);
    expect((await plan(`&workerId=${ali}`)).pagination.total).toBe(3);
    // The other hotel is untouched.
    expect(await q("SELECT id FROM el_waha_new.cleaning_tasks")).toEqual([]);
  });

  it("moves a room to another worker and leaves out rooms that are clean", async () => {
    const r = await post("assign", {
      roomIds: [rooms["104"], rooms["106"], rooms["107"]],
      workerId: ali,
    });
    expect(r.body).toMatchObject({ assigned: 1, skipped: 2 });
    expect((await mine()).rooms).toHaveLength(4);
    expect(
      (await post("assign", { roomIds: [rooms["104"]], workerId: plumber }))
        .status,
    ).toBe(409);
  });

  it("lets the worker finish only their own rooms, and makes them ready", async () => {
    const [first] = (await mine()).rooms;
    expect(first).not.toHaveProperty("workerId");
    const url = `/portal/my-cleaning/${first.taskId}/done`;

    portalUser = { profileDbId: badrProfile, propertyId: 1 };
    expect((await call("POST", url)).status).toBe(404);
    expect(await roomStatus("101")).toBe("dirty");
    // Same task id in the other hotel, or a resident who cleans nothing.
    portalUser = { profileDbId: aliProfile, propertyId: 2 };
    expect((await call("POST", url)).status).toBe(404);
    portalUser = { profileDbId: await profile("GUEST"), propertyId: 1 };
    expect((await mine()).isCleaner).toBe(false);
    expect((await call("POST", url)).status).toBe(404);

    portalUser = { profileDbId: aliProfile, propertyId: 1 };
    expect((await call("POST", url)).status).toBe(200);
    expect(await roomStatus("101")).toBe("available");
    // A second tap changes nothing.
    expect((await call("POST", url)).status).toBe(200);
    const done = (await plan("&state=DONE")).data;
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      roomNumber: "101",
      workerName: "Ali",
      doneBy: "Ali X",
    });
    expect((await plan()).workers[0]).toMatchObject({ open: 3, done: 1 });
  });

  it("closes the task when the room is marked clean on the rooms screen", async () => {
    const r = await call("PATCH", `/api/rooms/${rooms["105"]}/status`, {
      propertyId: 1,
      status: "occupied",
    });
    expect(r.status).toBe(200);
    const row = (await plan("&search=105")).data[0];
    expect(row).toMatchObject({ state: "DONE", doneBy: "boss" });
  });

  it("does not finish a room closed for maintenance", async () => {
    await q(
      "UPDATE taal_housing.rooms SET status = 'out_of_order' WHERE id = $1",
      [rooms["102"]],
    );
    const row = (await mine()).rooms.find((r: any) => r.roomNumber === "102");
    expect(row.state).toBe("BLOCKED");
    const r = await call("POST", `/portal/my-cleaning/${row.taskId}/done`);
    expect(r.body.code).toBe("ROOM_CLOSED");
    expect(await roomStatus("102")).toBe("out_of_order");
  });

  it("sends a room back to the same worker with a note", async () => {
    const [done] = (await plan("&search=101")).data;
    expect(
      (await post(`${done.taskId}/return`, { notes: "الأرض" })).status,
    ).toBe(200);
    expect(await roomStatus("101")).toBe("dirty");
    expect(
      (await mine()).rooms.find((r: any) => r.roomNumber === "101"),
    ).toMatchObject({ state: "ASSIGNED", notes: "الأرض", doneAt: null });
    expect((await post(`${done.taskId}/return`, { notes: "" })).body.code).toBe(
      "NOT_DONE",
    );

    // A lived-in room stays occupied.
    const [lived] = (await plan("&search=105")).data;
    await post(`${lived.taskId}/return`, {});
    expect(await roomStatus("105")).toBe("occupied_dirty");
  });

  it("puts a room that got dirty again back with nobody, keeping the record", async () => {
    const [row] = (await mine()).rooms.filter(
      (r: any) => r.roomNumber === "103",
    );
    await call("POST", `/portal/my-cleaning/${row.taskId}/done`);
    await q("UPDATE taal_housing.rooms SET status = 'dirty' WHERE id = $1", [
      rooms["103"],
    ]);
    expect((await plan("&search=103")).data[0]).toMatchObject({
      state: "UNASSIGNED",
      workerId: null,
    });
    await post("assign", { roomIds: [rooms["103"]], workerId: badr });
    expect((await plan("&search=103")).data[0].workerName).toBe("Badr");
    expect(
      await q(
        `SELECT status FROM taal_housing.cleaning_tasks
          WHERE room_id = $1 ORDER BY id`,
        [rooms["103"]],
      ),
    ).toEqual([{ status: "DONE" }, { status: "PENDING" }]);
  });

  it("takes rooms out of the plan", async () => {
    const r = await post("assign", {
      roomIds: [rooms["103"], rooms["104"]],
      workerId: null,
    });
    expect(r.body.removed).toBe(2);
    expect((await plan("&search=104")).data[0].state).toBe("UNASSIGNED");
  });

  it("keeps yesterday out of today", async () => {
    const [row] = (await mine()).rooms.filter(
      (r: any) => r.roomNumber === "101",
    );
    await q("UPDATE taal_housing.cleaning_tasks SET plan_date = plan_date - 1");
    expect((await mine()).rooms).toEqual([]);
    expect(
      (await call("POST", `/portal/my-cleaning/${row.taskId}/done`)).status,
    ).toBe(404);
  });

  it("asks for the right permission", async () => {
    denied = ["housekeeping.assign"];
    expect(
      (await call("GET", "/api/housekeeping-plan?propertyId=1")).status,
    ).toBe(200);
    const body = { roomIds: [rooms["103"]], workerId: ali };
    expect((await post("assign", body)).status).toBe(403);
    expect((await post("distribute", { workerIds: [ali] })).status).toBe(403);
    expect((await post("1/return", {})).status).toBe(403);
    denied = ["housekeeping.view"];
    expect(
      (await call("GET", "/api/housekeeping-plan?propertyId=1")).status,
    ).toBe(403);
    denied = [];
    // Checked against one hotel, acting on another.
    expect(
      (
        await call("POST", "/api/housekeeping-plan/assign?propertyId=2", {
          propertyId: 1,
          ...body,
        })
      ).status,
    ).toBe(400);
  });

  it("links a worker to an employee profile and unlinks them", async () => {
    const url = `/api/workers/${onLeave}?propertyId=1`;
    const get = async () =>
      (await call("GET", "/api/workers?propertyId=1&search=Gone")).body.data[0];
    await call("PUT", url, { profileId: badrProfile });
    expect(await get()).toMatchObject({
      profileId: badrProfile,
      profileCode: "BADR",
      profileName: "BADR X",
    });
    // An edit that does not mention the profile keeps it.
    await call("PUT", url, { notes: "n" });
    expect((await get()).profileId).toBe(badrProfile);
    await call("PUT", url, { profileId: null });
    expect((await get()).profileId).toBeNull();
  });
});
