/**
 * The dashboard's room and ticket figures, and the ticket tabs, over HTTP
 * against a throwaway Postgres database: the same rooms read the same on every
 * screen and no ticket is missing from the tabs.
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

const pass = () => (_req: any, _res: any, next: any) => next();
vi.mock("../../middlewares/permissions.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requirePermission: pass,
  requireAnyPermission: pass,
  requireSuperAdmin: pass,
  hasPermission: () => true,
}));
vi.mock("../../lib/activity-logger.js", () => ({ logActivity: vi.fn() }));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

describe.skipIf(!ADMIN_URL)("dashboard figures", () => {
  let server: Server;
  let base: string;
  let admin: any;
  let db: any;
  let dbName: string;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;
  const get = async (url: string) => {
    const r = await fetch(`${base}/api${url}`);
    expect(r.status).toBe(200);
    return (await r.json()) as any;
  };

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    admin = await connect(ADMIN_URL!);
    dbName = `dash_figures_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties (id serial PRIMARY KEY, name text, display_name text,
                                             code text, schema_name text, status text DEFAULT 'active');
             INSERT INTO public.properties (name, code, schema_name) VALUES ('Hotel A', 'A', 'hotel_a');
             CREATE SCHEMA hotel_a;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");

    await q(`INSERT INTO hotel_a.buildings (name) VALUES ('B1');
             INSERT INTO hotel_a.floors (building_id, floor_number) VALUES (1, '1');`);
    // Ten rooms: one resident in a room that waits for cleaning, six vacant
    // and dirty, two ready, one out of service.
    await q(`INSERT INTO hotel_a.rooms (room_number, capacity, status, current_occupancy) VALUES
               ('R1', 2, 'occupied_dirty', 1),
               ('R2', 2, 'dirty', 0), ('R3', 2, 'dirty', 0), ('R4', 2, 'dirty', 0),
               ('R5', 2, 'dirty', 0), ('R6', 2, 'dirty', 0), ('R7', 2, 'dirty', 0),
               ('R8', 2, 'available', 0), ('R9', 2, 'available', 0),
               ('R10', 2, 'out_of_service', 0);
             UPDATE hotel_a.rooms SET building_id = 1, floor_id = 1;
             INSERT INTO hotel_a.profiles
               (profile_id, national_id, first_name, last_name, hire_date, company_name, status)
               VALUES ('E1', 'N1', 'Test', 'Resident', '2025-01-01', '', 'ACTIVE');`);
    const today = new Date().toISOString();
    await q(
      `INSERT INTO hotel_a.assignments (profile_id, room_id, bed_number, check_in_date, status)
         SELECT p.id, r.id, 1, $1, 'ACTIVE'
         FROM hotel_a.profiles p, hotel_a.rooms r WHERE r.room_number = 'R1'`,
      [today],
    );
    await q(`INSERT INTO hotel_a.maintenance (room_id, problem_type, status, category, reported_by)
               SELECT r.id, 'HVAC', s, 'maintenance', 'test'
               FROM hotel_a.rooms r,
                    unnest(ARRAY['pending', 'open', 'in_progress', 'resolved', 'closed', 'closed']) s
               WHERE r.room_number = 'R1'`);

    const { default: dashboardRouter } = await import("../dashboard/index.js");
    const { default: maintenanceRouter } = await import("../maintenance.js");
    const app = express();
    app.use((req: any, _res, next) => {
      req.session = { userId: 1, username: "t" };
      req.authUser = {
        id: 1,
        username: "t",
        isSystemAdmin: true,
        roles: ["super_admin"],
        propertyIds: [],
      };
      next();
    });
    app.use("/api", dashboardRouter, maintenanceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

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

  const ROOMS = {
    total: 10,
    available: 2,
    occupied: 1,
    dirty: 6,
    occupiedDirty: 1,
    maintenance: 1,
  };

  it("splits the hotel's rooms into groups that add up", async () => {
    const a = await get("/dashboard/analytics?propertyId=1");
    expect(a.roomStatusBreakdown).toMatchObject({
      ...ROOMS,
      occupancyRate: 10,
    });
    expect(a.turnoverHealth).toMatchObject({ cleanRate: 20, pendingClean: 7 });
  });

  it("gives the same figures in the stats and in All Properties", async () => {
    const stats = await get("/dashboard/stats?propertyId=1");
    expect(stats).toMatchObject({
      totalRooms: 10,
      occupiedRooms: 1,
      availableRooms: 2,
      dirtyRooms: 7,
      maintenanceRooms: 1,
    });
    const all = await get("/dashboard/all-stats");
    expect(all.analytics.roomStatusBreakdown).toMatchObject(ROOMS);
    expect(all.totals).toMatchObject({ availableRooms: 2, cleanRate: 20 });
  });

  it("counts only vacant clean rooms as available, per building and floor too", async () => {
    const [building] = await get(
      "/dashboard/occupancy-by-building?propertyId=1",
    );
    expect(building).toMatchObject({ occupiedRooms: 1, availableRooms: 2 });
    const { housing, buildings } = await get(
      "/dashboard/housing-breakdown?propertyId=1",
    );
    expect(housing).toMatchObject({ occupiedRooms: 1, availableRooms: 2 });
    expect(buildings[0].availableRooms).toBe(2);
    expect(buildings[0].floors[0].availableRooms).toBe(2);
  });

  it("draws the timeline from the stays: nobody before the check-in", async () => {
    const { trendPoints } = await get("/dashboard/analytics?propertyId=1");
    expect(trendPoints.map((p: any) => p.occupancy)).toEqual([
      0, 0, 0, 0, 0, 0, 10,
    ]);
  });

  it("counts a pending ticket as open on the dashboard", async () => {
    const stats = await get("/dashboard/stats?propertyId=1");
    expect(stats).toMatchObject({
      openMaintenance: 2,
      inProgressMaint: 1,
      pendingMaintenance: 3,
    });
    expect((await get("/dashboard/all-stats")).totals.openMaintenance).toBe(3);
    const { data } = await get("/dashboard/tickets-overview?propertyId=1");
    expect(data.maintenance).toMatchObject({
      total: 6,
      open: 2,
      approved: 1,
      done: 3,
    });
  });

  it("shows every ticket in one of the status tabs", async () => {
    const list = (status?: string) =>
      get(`/maintenance?propertyId=1${status ? `&status=${status}` : ""}`);
    const { statusCounts } = await list();
    expect(statusCounts).toEqual({
      all: 6,
      open: 2,
      in_progress: 1,
      resolved: 1,
      closed: 2,
    });
    for (const tab of ["open", "in_progress", "resolved", "closed"]) {
      expect((await list(tab)).data).toHaveLength(statusCounts[tab]);
    }
    expect((await list("open")).data.map((t: any) => t.status).sort()).toEqual([
      "open",
      "pending",
    ]);
  });
});
