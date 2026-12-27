/**
 * The nightly housekeeping rule against a throwaway Postgres database: rooms
 * people live in need cleaning again, clean vacant rooms stay ready.
 * Self-skips unless PROPERTY_BACKUP_TEST_DATABASE_URL is set (CI sets it).
 * Never point it at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("../websocket.js", () => ({ broadcastToProperty: vi.fn() }));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

describe.skipIf(!ADMIN_URL)("nightly housekeeping rule", () => {
  let adminDb: any;
  let db: any;
  let dbName: string;
  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    adminDb = await connect(ADMIN_URL!);
    dbName = `hk_night_${randomBytes(4).toString("hex")}`;
    await adminDb.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties
               (id serial PRIMARY KEY, name text, display_name text,
                status text DEFAULT 'active', schema_name text);
             INSERT INTO public.properties (name, schema_name)
             VALUES ('Taal', 'taal_housing');
             CREATE SCHEMA taal_housing;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
  }, 120_000);

  afterAll(async () => {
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

  it("keeps clean vacant rooms clean, night after night", async () => {
    const rooms: [string, number, string][] = [
      // status before, residents, status after
      ["available", 0, "available"],
      ["inspected", 0, "inspected"],
      ["dirty", 0, "dirty"],
      ["occupied", 2, "occupied_dirty"],
      ["occupied_dirty", 1, "occupied_dirty"],
      ["occupied_vacation", 1, "occupied_vacation"],
      ["out_of_service", 0, "out_of_service"],
      ["out_of_order", 0, "out_of_order"],
      // Recorded as vacant although somebody lives in it.
      ["available", 1, "dirty"],
    ];
    for (const [i, [status, residents]] of rooms.entries())
      await q(
        `INSERT INTO taal_housing.rooms
           (room_number, capacity, gender, status, current_occupancy)
         VALUES ($1, 2, 'M', $2, $3)`,
        [String(100 + i), status, residents],
      );

    const { withTenant } = await import("@workspace/db");
    const { markRoomsForCleaning } = await import("../housekeeping-cron");
    for (let night = 0; night < 2; night++) {
      await withTenant(1, (tenantDb) => markRoomsForCleaning(tenantDb));
      const after = await q(
        "SELECT status FROM taal_housing.rooms ORDER BY room_number",
      );
      expect(after.map((r: any) => r.status)).toEqual(rooms.map((r) => r[2]));
    }
  });
});
