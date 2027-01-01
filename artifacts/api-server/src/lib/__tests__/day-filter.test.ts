// Days on the server run from midnight to midnight in Cairo. The SQL rules run
// on a real Postgres when CI gives one.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgDialect, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { and, sql } from "drizzle-orm";
import { hotelDaySql, sqlHotelDay, withinDays } from "../day-filter.js";
import { isBeforeDay, toDay } from "../date-range.js";
import { occupancyTrend } from "../occupancy-trend.js";
import { stayDaysInHouse } from "../stay-days.js";

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const AFTER_MIDNIGHT = {
  winter: { at: "2026-12-31T22:30:00.000Z", day: "2027-01-01" },
  summer: { at: "2026-07-14T21:30:00.000Z", day: "2026-07-15" },
};

describe("a day on the server", () => {
  it("is the new day right after midnight in Cairo", () => {
    for (const { at, day } of Object.values(AFTER_MIDNIGHT)) {
      expect(toDay(at)).toBe(day);
      expect(toDay(new Date(at))).toBe(day);
    }
    expect(toDay("2027-01-10")).toBe("2027-01-10");
    expect(toDay("2027-01-10T00:00:00.000Z")).toBe("2027-01-10");
  });

  it("keeps the whole last day of a filter", () => {
    expect(isBeforeDay("2027-01-10", "2027-01-10T18:00:00Z")).toBe(false);
    expect(isBeforeDay("2027-01-10", "2027-01-10T22:30:00Z")).toBe(true);
    expect(isBeforeDay(null, "2027-01-10")).toBe(false);
  });

  it("counts stays and beds by the Cairo day", () => {
    const now = new Date(AFTER_MIDNIGHT.winter.at);
    expect(stayDaysInHouse("2026-12-31", null, "ACTIVE", now)).toBe(1);
    const points = occupancyTrend({
      stays: [
        {
          roomId: 1,
          status: "checked_out",
          checkInDate: "2026-12-30",
          checkOutDate: AFTER_MIDNIGHT.winter.at,
        },
      ],
      capacityByRoom: new Map([[1, 2]]),
      days: 3,
      now,
    });
    expect(points.map((p) => [p.date, p.occupiedBeds])).toEqual([
      ["2026-12-30", 1],
      ["2026-12-31", 1],
      ["2027-01-01", 0],
    ]);
  });
});

describe.skipIf(!ADMIN_URL)("day filters in Postgres", () => {
  const scans = pgTable("day_scans", {
    at: timestamp("at", { withTimezone: true }),
    day: text("day"),
  });
  let db: any;
  const rows = async (where: any) => {
    const q = new PgDialect().sqlToQuery(
      sql`SELECT ${scans.day} AS day FROM ${scans} WHERE ${where} ORDER BY ${scans.at}`,
    );
    return (await db.query(q.sql, q.params)).rows.map((r: any) => r.day);
  };

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    db = await connect(ADMIN_URL!);
    await db.query("CREATE TEMP TABLE day_scans (at timestamptz, day text)");
    await db.query(
      `INSERT INTO day_scans VALUES
        ('2026-07-14 20:59:59+00','14/07'), ('2026-07-14 21:30:00+00','15/07'),
        ('2026-07-15 20:59:59+00','15/07 late'), ('2026-07-15 21:00:00+00','16/07'),
        ('2026-12-31 21:59:59+00','31/12'), ('2026-12-31 22:30:00+00','01/01')`,
    );
  });
  afterAll(() => db?.end());

  it("takes the Cairo day, both ends included", async () => {
    const day = (from: string | null, to: string | null) =>
      rows(and(...withinDays(scans.at, from, to)));
    expect(await day("2026-07-15", "2026-07-15")).toEqual([
      "15/07",
      "15/07 late",
    ]);
    expect(await day("2026-12-31", "2026-12-31")).toEqual(["31/12"]);
    expect(await day("2027-01-01", null)).toEqual(["01/01"]);
    expect(withinDays(scans.at, "", undefined)).toEqual([]);
  });

  it("reads the day of a text date like the rest of the system", async () => {
    await db.query("DELETE FROM day_scans");
    const stored = {
      "2027-01-10": "2027-01-10",
      "2027-01-10T00:00:00.000Z": "2027-01-10",
      "2026-12-31T22:30:00.000Z": "2027-01-01",
      "2026-07-14 21:30:00+00": "2026-07-15",
      "2027-01-10 23:30:00": "2027-01-10",
    };
    for (const [value, want] of Object.entries(stored)) {
      const { rows: r } = await db.query(
        `SELECT ${hotelDaySql("v")} AS day FROM (SELECT $1::text AS v) t`,
        [value],
      );
      expect(r[0].day).toBe(want);
      expect(toDay(value)).toBe(want);
      await db.query("INSERT INTO day_scans VALUES (now(), $1)", [value]);
    }
    expect(await rows(sql`${sqlHotelDay(scans.day)} = '2027-01-01'`)).toEqual([
      "2026-12-31T22:30:00.000Z",
    ]);
  });
});
