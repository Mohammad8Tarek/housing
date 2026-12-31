/**
 * What a server start, and the manual migrate command, may do to data that is
 * already there: people, stays, rooms and inventory stay as they were left.
 * The database part runs against a throwaway Postgres database and self-skips
 * unless PROPERTY_BACKUP_TEST_DATABASE_URL is set (CI sets it).
 * Never point it at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("../../websocket.js", () => ({ broadcastToProperty: vi.fn() }));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
  ),
  "utf8",
);

const values = (list: string) =>
  [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();

describe("the manual migrate command", () => {
  it.each(["profiles", "reservations", "assignments", "rooms", "maintenance"])(
    "only rewrites a %s status its constraint refuses",
    (table) => {
      const rewritten = MASTER.match(
        new RegExp(
          `UPDATE ${table}\\s+SET status = '\\w+'\\s+WHERE status IS NULL OR status = '' OR status NOT IN \\(([^)]*)\\)`,
        ),
      );
      const allowed = MASTER.match(
        new RegExp(
          `ADD CONSTRAINT chk_${table}_status\\s+CHECK \\(status IN \\(([^)]*)\\)`,
        ),
      );
      expect(values(rewritten![1]!)).toEqual(values(allowed![1]!));
    },
  );
});

describe.skipIf(!ADMIN_URL)("data already in the database", () => {
  let admin: any;
  let db: any;
  let dbName: string;
  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  const addProfile = async (
    schema: string,
    code: string,
    nationalId: string,
    status: string,
  ): Promise<number> =>
    (
      await q(
        `INSERT INTO ${schema}.profiles
           (profile_id, national_id, first_name, last_name, hire_date, company_name, status)
         VALUES ($1, $2, 'Test', $1, '2025-01-01', '', $3) RETURNING id`,
        [code, nationalId, status],
      )
    )[0].id;
  const addStay = (schema: string, profileId: number, roomId: number) =>
    q(
      `INSERT INTO ${schema}.assignments (profile_id, room_id, check_in_date, status)
       VALUES ($1, $2, '2026-12-01', 'ACTIVE')`,
      [profileId, roomId],
    );
  const people = (schema: string) =>
    q(
      `SELECT id, profile_id, status, vacation_notes FROM ${schema}.profiles ORDER BY id`,
    );
  const stays = (schema: string) =>
    q(
      `SELECT id, profile_id, room_id, status, notes FROM ${schema}.assignments ORDER BY id`,
    );

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    admin = await connect(ADMIN_URL!);
    dbName = `startup_data_${randomBytes(4).toString("hex")}`;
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
    await db.query(MASTER);
    await q("SET search_path TO public");
    for (const schema of ["hotel_a", "hotel_b"])
      await q(
        `INSERT INTO ${schema}.rooms (room_number, capacity) SELECT 'R' || g, 4 FROM generate_series(1, 10) g`,
      );
  }, 120_000);

  afterAll(async () => {
    const { pool } = await import("@workspace/db");
    await pool.end().catch(() => {});
    await db?.end().catch(() => {});
    if (admin) {
      await admin
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
      await admin.end().catch(() => {});
    }
  });

  it("the migrate command keeps moved and departed people, and rooms in cleaning", async () => {
    await addProfile("hotel_a", "MOVED", "N-moved", "TRANSFERRED");
    await addProfile("hotel_a", "GONE", "N-gone", "DEPARTED");
    await q(`UPDATE hotel_a.rooms SET status = 'in_cleaning' WHERE id = 9`);
    await q(`UPDATE hotel_a.rooms SET status = 'inspected' WHERE id = 10`);

    await db.query(MASTER);
    await q("SET search_path TO public");

    expect(
      await q(
        `SELECT status FROM hotel_a.profiles WHERE profile_id IN ('MOVED', 'GONE') ORDER BY id`,
      ),
    ).toEqual([{ status: "TRANSFERRED" }, { status: "DEPARTED" }]);
    expect(
      await q(
        `SELECT status FROM hotel_a.rooms WHERE id IN (9, 10) ORDER BY id`,
      ),
    ).toEqual([{ status: "in_cleaning" }, { status: "inspected" }]);
  }, 60_000);

  it("a server start ends nobody's stay and moves nobody", async () => {
    // Two different people with the same staff code, both housed.
    const a = await addProfile("hotel_a", "700", "N-1", "ACTIVE");
    const b = await addProfile("hotel_b", "700", "N-2", "ACTIVE");
    await addStay("hotel_a", a, 1);
    await addStay("hotel_b", b, 1);
    // The same person housed in both hotels: for a person to sort out.
    await addStay(
      "hotel_a",
      await addProfile("hotel_a", "701", "N-3", "ACTIVE"),
      2,
    );
    await addStay(
      "hotel_b",
      await addProfile("hotel_b", "701", "N-3", "ACTIVE"),
      2,
    );
    // A different person, not housed, whose code hotel A also uses.
    await addProfile("hotel_b", "MOVED", "N-other", "ACTIVE");
    // A stay in hotel B whose profile row is gone; hotel A has somebody else
    // under that row number, housed there.
    const housedInA = await addProfile("hotel_a", "702", "N-4", "ACTIVE");
    await q(`UPDATE hotel_a.profiles SET id = 9001 WHERE id = $1`, [housedInA]);
    await addStay("hotel_a", 9001, 3);
    await addStay("hotel_b", 9001, 3);

    const before = {
      a: await people("hotel_a"),
      b: await people("hotel_b"),
      staysA: await stays("hotel_a"),
      staysB: await stays("hotel_b"),
    };
    const { runPostMigrationTasks } = await import("../index.js");
    await runPostMigrationTasks();

    expect({
      a: await people("hotel_a"),
      b: await people("hotel_b"),
      staysA: await stays("hotel_a"),
      staysB: await stays("hotel_b"),
    }).toEqual(before);
  }, 60_000);

  it("a server start still archives the profile a move left behind", async () => {
    const old = await addProfile("hotel_a", "703", "N-5", "ACTIVE");
    const now = await addProfile("hotel_b", "703", "N-5", "ACTIVE");
    await addStay("hotel_b", now, 4);

    const { runPostMigrationTasks } = await import("../index.js");
    await runPostMigrationTasks();

    expect((await people("hotel_a")).find((p: any) => p.id === old)).toEqual(
      expect.objectContaining({ status: "TRANSFERRED" }),
    );
    expect((await people("hotel_b")).find((p: any) => p.id === now)).toEqual(
      expect.objectContaining({ status: "ACTIVE" }),
    );
  }, 60_000);

  it("a server start keeps inventory added by hand", async () => {
    await q(
      `UPDATE hotel_a.rooms SET features_list = ARRAY['TV'] WHERE id = 5`,
    );
    await q(
      `INSERT INTO hotel_a.room_inventory (room_id, item_name, notes)
       VALUES (5, 'Chair', NULL), (5, 'Desk', ''), (5, 'Fridge', 'Generated from room features')`,
    );

    const { runPostMigrationTasks } = await import("../index.js");
    await runPostMigrationTasks();

    expect(
      (
        await q(
          `SELECT item_name FROM hotel_a.room_inventory WHERE room_id = 5 ORDER BY item_name`,
        )
      ).map((r: any) => r.item_name),
      // Fridge was generated from a feature the room no longer has.
    ).toEqual(["Chair", "Desk", "TV"]);
  }, 60_000);
});
