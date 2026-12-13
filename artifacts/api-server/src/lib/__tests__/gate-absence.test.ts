/**
 * Residents with no gate activity for N days (lib/gate-absence.ts).
 *
 * The Postgres part needs a scratch server and self-skips without one: set
 * PROPERTY_BACKUP_TEST_DATABASE_URL to an admin connection string (CI does).
 * It creates and drops its own throwaway database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { connect } from "@workspace/db/property-backup";
import {
  absentResidentConditionSql,
  absentResidentsCountSql,
  absentResidentsListSql,
  ABSENCE_DAYS_SETTING_SQL,
  daysBefore,
  daysSince,
  normalizeAbsenceDays,
} from "../gate-absence.js";

describe("normalizeAbsenceDays", () => {
  it("defaults to 7 when unset, turns off at 0 or below, caps at 90", () => {
    expect(normalizeAbsenceDays(null)).toBe(7);
    expect(normalizeAbsenceDays(undefined)).toBe(7);
    expect(normalizeAbsenceDays(0)).toBe(0);
    expect(normalizeAbsenceDays(-3)).toBe(0);
    expect(normalizeAbsenceDays("abc")).toBe(0);
    expect(normalizeAbsenceDays(5)).toBe(5);
    expect(normalizeAbsenceDays("10")).toBe(10);
    expect(normalizeAbsenceDays(400)).toBe(90);
  });
});

describe("dates", () => {
  it("daysBefore counts calendar days across a month end", () => {
    expect(daysBefore("2026-03-02", 7)).toBe("2026-02-23");
  });
  it("daysSince floors whole days and is null when never scanned", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    expect(daysSince("2026-12-10T13:00:00Z", now)).toBe(2);
    expect(daysSince(null, now)).toBeNull();
  });
});

describe("SQL builders", () => {
  it("only embeds the validated number of days and dates", () => {
    const s = absentResidentConditionSql(7, "2026-12-13");
    expect(s).toContain("interval '7 days'");
    expect(s).toContain("'2026-12-06'");
    expect(() => absentResidentConditionSql(0, "2026-12-13")).toThrow();
    expect(() => absentResidentConditionSql(7, "2026-12-13'; --")).toThrow();
  });
});

// ─── Against a real Postgres ────────────────────────────────────────────────
const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
type Client = Awaited<ReturnType<typeof connect>>;

describe.skipIf(!ADMIN_URL)("absent residents (Postgres)", () => {
  let admin: Client;
  let db: Client;
  let dbName: string;
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (n: number) => daysBefore(today, n);
  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  beforeAll(async () => {
    admin = await connect(ADMIN_URL!);
    dbName = `gate_absence_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    db = await connect(url.toString());
    // Just the columns the queries read, in a tenant-like schema.
    await q(`
      CREATE SCHEMA t1;
      SET search_path TO t1, public;
      CREATE TABLE settings (id serial PRIMARY KEY, absence_alert_days integer);
      CREATE TABLE buildings (id serial PRIMARY KEY, name text);
      CREATE TABLE rooms (id serial PRIMARY KEY, room_number text, building_id integer);
      CREATE TABLE profiles (
        id serial PRIMARY KEY, profile_id text NOT NULL, first_name text,
        last_name text, department text, status text,
        vacation_start_date text, vacation_end_date text);
      CREATE TABLE profile_vacations (
        id serial PRIMARY KEY, profile_id integer, start_date text,
        end_date text, actual_return_date text, status text);
      CREATE TABLE assignments (
        id serial PRIMARY KEY, profile_id integer, room_id integer,
        bed_number integer, check_in_date text NOT NULL, status text);
      CREATE TABLE gate_logs (
        id serial PRIMARY KEY, profile_id integer, employee_id text,
        direction text, scanned_at timestamptz NOT NULL);
      INSERT INTO buildings (name) VALUES ('A');
      INSERT INTO rooms (room_number, building_id) VALUES ('101', 1);
    `);
  });

  afterAll(async () => {
    await db?.end().catch(() => {});
    if (admin && dbName) {
      await admin
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
    }
    await admin?.end().catch(() => {});
  });

  /** Adds an active resident and returns their profile id. */
  const resident = async (
    code: string,
    checkIn: string,
    extra: { status?: string; vacStart?: string; vacEnd?: string } = {},
  ) => {
    const [p] = await q(
      `INSERT INTO profiles (profile_id, first_name, status, vacation_start_date, vacation_end_date)
       VALUES ($1, $1, $2, $3, $4) RETURNING id`,
      [
        code,
        extra.status ?? "ASSIGNED",
        extra.vacStart ?? null,
        extra.vacEnd ?? null,
      ],
    );
    await q(
      `INSERT INTO assignments (profile_id, room_id, bed_number, check_in_date, status)
       VALUES ($1, 1, 1, $2, 'ACTIVE')`,
      [p.id, checkIn],
    );
    return p.id as number;
  };
  const scan = (
    profileId: number | null,
    code: string,
    ago: string,
    dir = "IN",
  ) =>
    q(
      `INSERT INTO gate_logs (profile_id, employee_id, direction, scanned_at)
       VALUES ($1, $2, $3, now() - $4::interval)`,
      [profileId, code, dir, ago],
    );
  const absentCodes = async (days = 7) =>
    (await q(absentResidentsListSql(days, today))).map((r) => r.employee_code);

  it("flags nobody while the property's gate logged nothing for 30 days", async () => {
    const id = await resident("OLD1", daysAgo(60));
    await scan(id, "OLD1", "40 days", "OUT");
    expect(await absentCodes()).toEqual([]);
    const [{ count }] = await q(absentResidentsCountSql(7, today));
    expect(count).toBe(0);
  });

  it("lists silent residents and keeps out recent, new and vacation stays", async () => {
    // The gate is in use: someone passed today.
    const active = await resident("ACT", daysAgo(60));
    await scan(active, "ACT", "2 hours");
    // Scanned by employee code only (device scan without profile id), 3 days ago.
    await resident("BYCODE", daysAgo(60));
    await scan(null, "BYCODE", "3 days");
    // Checked in yesterday, never scanned.
    await resident("NEW", daysAgo(1));
    // On vacation now (status).
    await resident("VAC", daysAgo(60), { status: "VACATION" });
    // Back from a vacation 2 days ago.
    const back = await resident("BACK", daysAgo(60));
    await q(
      `INSERT INTO profile_vacations (profile_id, start_date, end_date, status)
       VALUES ($1, $2, $3, 'COMPLETED')`,
      [back, daysAgo(20), daysAgo(2)],
    );
    // Long vacation that was cancelled does not protect anyone.
    const cancelled = await resident("CXL", daysAgo(60));
    await q(
      `INSERT INTO profile_vacations (profile_id, start_date, end_date, status)
       VALUES ($1, $2, $3, 'CANCELLED')`,
      [cancelled, daysAgo(10), daysAgo(1)],
    );
    // Silent for 12 days, last seen going out.
    const gone = await resident("GONE", daysAgo(60));
    await scan(gone, "GONE", "12 days", "OUT");

    const codes = await absentCodes();
    // Never-scanned CXL first, then by oldest last scan: OLD1 (40d), GONE (12d).
    expect(codes).toEqual(expect.arrayContaining(["OLD1", "GONE", "CXL"]));
    expect(codes).toHaveLength(3);
    expect(codes[0]).toBe("CXL"); // never scanned comes first

    const rows = await q(absentResidentsListSql(7, today));
    const goneRow = rows.find((r) => r.employee_code === "GONE");
    expect(goneRow.last_direction).toBe("OUT");
    expect(goneRow.room_number).toBe("101");
    expect(goneRow.building_name).toBe("A");
    expect(daysSince(goneRow.last_scan_at)).toBe(12);

    const [{ count }] = await q(absentResidentsCountSql(7, today));
    expect(count).toBe(3);
    // A longer threshold drops GONE (12 days) but keeps OLD1 (40 days).
    expect((await absentCodes(14)).sort()).toEqual(["CXL", "OLD1"]);
  });

  it("works as a WHERE condition and ignores checked-out stays", async () => {
    await q(`UPDATE assignments SET status = 'CHECKED_OUT'
             WHERE profile_id = (SELECT id FROM profiles WHERE profile_id = 'GONE')`);
    const rows = await q(`
      SELECT profiles.profile_id FROM assignments
      JOIN profiles ON profiles.id = assignments.profile_id
      WHERE assignments.status = 'ACTIVE' AND ${absentResidentConditionSql(7, today)}`);
    expect(rows.map((r) => r.profile_id).sort()).toEqual(["CXL", "OLD1"]);
  });

  it("reads the setting, and falls back when the column is missing", async () => {
    await q("INSERT INTO settings (absence_alert_days) VALUES (10)");
    const [row] = await q(ABSENCE_DAYS_SETTING_SQL);
    expect(normalizeAbsenceDays(row.days)).toBe(10);
    await q("ALTER TABLE settings DROP COLUMN absence_alert_days");
    const [row2] = await q(ABSENCE_DAYS_SETTING_SQL);
    expect(normalizeAbsenceDays(row2.days)).toBe(7);
  });
});
