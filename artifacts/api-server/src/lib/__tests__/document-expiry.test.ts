/**
 * ID card / passport / contract expiry alerts (lib/document-expiry.ts).
 *
 * The Postgres part needs a scratch server and self-skips without one: set
 * PROPERTY_BACKUP_TEST_DATABASE_URL to an admin connection string (CI does).
 * It creates and drops its own throwaway database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { connect } from "@workspace/db/property-backup";
import {
  DOCUMENT_ALERT_DAYS_SETTING_SQL,
  daysAfter,
  daysUntil,
  documentDatesForMove,
  dueDocumentsCountSql,
  dueDocumentsListSql,
  dueDocumentsReportUrl,
  normalizeDocumentAlertDays,
  type DocumentDates,
} from "../document-expiry.js";

describe("normalizeDocumentAlertDays", () => {
  it("defaults to 30 when unset, turns off at 0 or below, caps at 180", () => {
    expect(normalizeDocumentAlertDays(null)).toBe(30);
    expect(normalizeDocumentAlertDays(undefined)).toBe(30);
    expect(normalizeDocumentAlertDays("")).toBe(30);
    expect(normalizeDocumentAlertDays(0)).toBe(0);
    expect(normalizeDocumentAlertDays(-1)).toBe(0);
    expect(normalizeDocumentAlertDays("abc")).toBe(0);
    expect(normalizeDocumentAlertDays("45")).toBe(45);
    expect(normalizeDocumentAlertDays(999)).toBe(180);
  });
});

describe("dates", () => {
  it("daysAfter counts calendar days across a month end", () => {
    expect(daysAfter("2026-01-30", 30)).toBe("2026-03-01");
  });
  it("daysUntil is negative once expired", () => {
    expect(daysUntil("2026-12-20", "2026-12-16")).toBe(4);
    expect(daysUntil("2026-12-10T00:00:00Z", "2026-12-16")).toBe(-6);
  });
  it("report address carries the window and All Properties", () => {
    expect(dueDocumentsReportUrl(30)).toBe(
      "/reports?tab=expiring_documents&status=due_30",
    );
    expect(dueDocumentsReportUrl(45, true)).toContain("&propertyId=all");
  });
});

describe("SQL builders", () => {
  it("only embeds the validated number of days and dates", () => {
    const s = dueDocumentsCountSql(30, "2026-12-16");
    expect(s).toContain("'2027-01-15'");
    expect(s).toContain("'2026-12-16'");
    expect(() => dueDocumentsCountSql(0, "2026-12-16")).toThrow();
    expect(() => dueDocumentsCountSql(181, "2026-12-16")).toThrow();
    expect(() => dueDocumentsListSql(30, "2026-12-16'; --")).toThrow();
  });
});

// ─── Against a real Postgres ────────────────────────────────────────────────
const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
type Client = Awaited<ReturnType<typeof connect>>;

describe.skipIf(!ADMIN_URL)("due documents (Postgres)", () => {
  let admin: Client;
  let db: Client;
  let dbName: string;
  const today = "2026-12-16";
  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  beforeAll(async () => {
    admin = await connect(ADMIN_URL!);
    dbName = `doc_expiry_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    db = await connect(url.toString());
    // Just the columns the queries read, in a tenant-like schema.
    await q(`
      CREATE SCHEMA t1;
      SET search_path TO t1, public;
      CREATE TABLE settings (id serial PRIMARY KEY);
      CREATE TABLE buildings (id serial PRIMARY KEY, name text);
      CREATE TABLE rooms (id serial PRIMARY KEY, room_number text, building_id integer);
      CREATE TABLE profiles (
        id serial PRIMARY KEY, profile_id text NOT NULL, first_name text,
        last_name text, first_name_ar text, last_name_ar text,
        department text, status text, employment_type text,
        contract_end_date text, open_contract boolean NOT NULL DEFAULT false);
      CREATE TABLE assignments (
        id serial PRIMARY KEY, profile_id integer, room_id integer, status text);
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

  it("returns nothing (and does not fail) before the migration", async () => {
    await q(`INSERT INTO profiles (profile_id, status, contract_end_date)
             VALUES ('OLD', 'ACTIVE', '2027-06-01')`);
    const [c] = await q(dueDocumentsCountSql(30, today));
    expect(c).toMatchObject({ total: 0, expired: 0, people: 0 });
    const [s] = await q(DOCUMENT_ALERT_DAYS_SETTING_SQL);
    expect(s?.days ?? null).toBeNull();
    await q(`DELETE FROM profiles`);
  });

  it("lists expired and soon-expiring documents of current residents", async () => {
    await q(`
      ALTER TABLE settings ADD COLUMN document_expiry_alert_days integer NOT NULL DEFAULT 30;
      INSERT INTO settings DEFAULT VALUES;
      ALTER TABLE profiles ADD COLUMN id_expiry_date text;
      ALTER TABLE profiles ADD COLUMN passport_expiry_date text;
      INSERT INTO profiles
        (profile_id, first_name, status, employment_type, open_contract,
         id_expiry_date, passport_expiry_date, contract_end_date)
      VALUES
        -- ID expired, passport in 10 days, contract far away
        ('A1', 'A', 'ACTIVE', 'INTERNAL', false, '2026-12-01', '2026-12-26T00:00:00Z', '2028-01-01'),
        -- on vacation: contract ends in 30 days (edge, included)
        ('B2', 'B', 'VACATION', 'INTERNAL', false, '', null, '2027-01-15'),
        -- open contract and third party: contract never counts
        ('C3', 'C', 'ACTIVE', 'INTERNAL', true, null, null, '2026-12-20'),
        ('D4', 'D', 'ACTIVE', 'THIRD_PARTY', false, null, null, '2026-12-20'),
        -- 31 days away: outside a 30-day window
        ('E5', 'E', 'ACTIVE', 'INTERNAL', false, '2027-01-16', null, null),
        -- not a current resident
        ('F6', 'F', 'CHECKED_OUT', 'INTERNAL', false, '2026-12-01', null, null),
        -- garbage date is ignored
        ('G7', 'G', 'ACTIVE', 'INTERNAL', false, 'soon', null, null);
      INSERT INTO assignments (profile_id, room_id, status)
        SELECT id, 1, 'ACTIVE' FROM profiles WHERE profile_id = 'A1';
    `);
    const [s] = await q(DOCUMENT_ALERT_DAYS_SETTING_SQL);
    expect(normalizeDocumentAlertDays(s.days)).toBe(30);

    const [c] = await q(dueDocumentsCountSql(30, today));
    expect(c).toMatchObject({ total: 3, expired: 1, people: 2 });

    const list = await q(dueDocumentsListSql(30, today));
    expect(list.map((r: any) => [r.code, r.kind, r.expiry_date])).toEqual([
      ["A1", "id", "2026-12-01"],
      ["A1", "passport", "2026-12-26"],
      ["B2", "contract", "2027-01-15"],
    ]);
    expect(list[0]).toMatchObject({ room_number: "101", building_name: "A" });
    expect(list[2].room_number).toBeNull();

    // A wider window picks up E5.
    const [wide] = await q(dueDocumentsCountSql(31, today));
    expect(wide.total).toBe(4);
  });
});

const dates = (over: Partial<DocumentDates>) => ({
  idExpiryDate: null,
  passportExpiryDate: null,
  contractEndDate: null,
  openContract: false,
  ...over,
});

describe("documentDatesForMove", () => {
  it("copies every date to a new profile", () => {
    const source = dates({
      idExpiryDate: "2027-01-01",
      passportExpiryDate: "2028-01-01",
      contractEndDate: "2029-01-01",
    });
    expect(documentDatesForMove(source)).toEqual(source);
  });

  it("keeps a date only the target hotel has", () => {
    const existing = dates({
      idExpiryDate: "2026-01-01",
      passportExpiryDate: "2026-02-01",
      contractEndDate: "2026-03-01",
    });
    expect(
      documentDatesForMove(dates({ idExpiryDate: "2030-01-01" }), existing),
    ).toEqual({ ...existing, idExpiryDate: "2030-01-01" });
  });

  it("moves an open contract without the old end date, and back", () => {
    const open = dates({ openContract: true });
    const ended = dates({ contractEndDate: "2026-03-01" });
    expect(documentDatesForMove(open, ended)).toEqual(open);
    expect(documentDatesForMove(ended, open)).toEqual(ended);
  });
});
