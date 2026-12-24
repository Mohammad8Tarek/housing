/**
 * POST /hostings/:id/extend and PATCH /hostings/:id over HTTP against a throwaway Postgres database.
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
import { cairoToday } from "../../validation/field-rules.js";

vi.mock("../../middlewares/permissions.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));
const logged: any[] = [];
vi.mock("../../lib/activity-logger.js", () => ({
  logActivity: vi.fn(async (entry: any) => {
    logged.push(entry);
  }),
}));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

/** The day `n` days from today. */
const day = (n: number) => {
  const d = new Date(`${cairoToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dmy = (n: number) => day(n).split("-").reverse().join("/");

describe.skipIf(!ADMIN_URL)("change a hosting's stay", () => {
  let server: Server;
  let base: string;
  let admin: any;
  let db: any;
  let dbName: string;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  const extend = async (id: number, body: Record<string, unknown>) => {
    const r = await fetch(`${base}/api/hostings/${id}/extend`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyId: 1, reason: "طلب الضيف", ...body }),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  /** Save the edit screen; dates are days from today. */
  const edit = async (
    id: number,
    {
      from,
      to,
      ...rest
    }: { from?: number; to?: number; roomId?: number | null; notes?: string },
  ) => {
    const r = await fetch(`${base}/api/hostings/${id}?propertyId=1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...rest,
        ...(from === undefined
          ? {}
          : { expectedFrom: `${day(from)}T00:00:00.000Z` }),
        ...(to === undefined ? {} : { expectedTo: `${day(to)}T00:00:00.000Z` }),
      }),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  /** A hosting in room `roomId` from 2 days ago to 3 days from now. */
  const addHosting = async (
    roomId: number,
    over: {
      profileId?: number;
      status?: string;
      from?: number;
      to?: number;
    } = {},
  ): Promise<number> => {
    const [row] = await q(
      `INSERT INTO taal_housing.hostings
         (profile_id, hosting_type, guests_count, expected_from, expected_to,
          room_id, status, notes, created_by)
       VALUES ($1, 'SEPARATE_ROOM', 2, $2, $3, $4, $5, '', 't') RETURNING id`,
      [
        over.profileId ?? roomId,
        `${day(over.from ?? -2)}T00:00:00.000Z`,
        `${day(over.to ?? 3)}T00:00:00.000Z`,
        roomId,
        over.status ?? "ACTIVE",
      ],
    );
    return row.id;
  };
  const endOf = async (id: number) =>
    (await q("SELECT * FROM taal_housing.hostings WHERE id = $1", [id]))[0]
      .expected_to;
  const addRequest = async (
    number: string,
    over: {
      roomId: number;
      hostingId?: number;
      from: number;
      to: number;
      status: string;
    },
  ) =>
    q(
      `INSERT INTO public.hosting_requests
         (request_number, property_id, visit_hotel_id, profile_name,
          clock_number, department, position, number_of_rooms, assigned_room_id,
          family_members_count, from_date, to_date, consumed_days, status,
          guest_hosting_id)
       VALUES ($1, 1, 1, 'Host', '100', 'IT', 'IT', 1, $2, 2, $3, $4, 5, $5, $6)`,
      [
        number,
        over.roomId,
        day(over.from),
        day(over.to),
        over.status,
        over.hostingId ?? null,
      ],
    );

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    admin = await connect(ADMIN_URL!);
    dbName = `host_ext_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties (id serial PRIMARY KEY, name text, schema_name text);
             INSERT INTO public.properties (name, schema_name) VALUES ('Taal', 'taal_housing');
             CREATE SCHEMA taal_housing;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
    await q(
      "INSERT INTO taal_housing.rooms (room_number, capacity) SELECT 'R' || g, 4 FROM generate_series(1, 20) g",
    );
    await q("DELETE FROM taal_housing.settings");
    await q("INSERT INTO taal_housing.settings (visit_max_nights) VALUES (7)");

    const { default: router } = await import("../hostings.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.session = { userId: 1, username: "t" };
      next();
    });
    app.use("/api", router);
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

  it("moves the end date and records the old date, new date and reason", async () => {
    const id = await addHosting(1);
    logged.length = 0;
    const r = await extend(id, { expectedTo: day(6) });
    expect(r.body).toMatchObject({ id, propertyId: 1, status: "ACTIVE" });
    expect(r.status).toBe(200);
    expect(await endOf(id)).toBe(`${day(6)}T00:00:00.000Z`);
    expect(r.body.notes).toBe(`[تمديد من ${dmy(3)} إلى ${dmy(6)}: طلب الضيف]`);
    expect(logged).toHaveLength(1);
    expect(logged[0].details).toMatchObject({
      previousEnd: day(3),
      newEnd: day(6),
      reason: "طلب الضيف",
    });
  });

  it("refuses an end date that is not later, and a finished hosting", async () => {
    const id = await addHosting(2);
    expect((await extend(id, { expectedTo: day(3) })).status).toBe(400);
    const done = await addHosting(2, { status: "COMPLETED", profileId: 90 });
    const r = await extend(done, { expectedTo: day(6) });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("NOT_EXTENDABLE");
    expect((await extend(99999, { expectedTo: day(6) })).status).toBe(404);
  });

  it("refuses when another hosting or a reservation holds the room", async () => {
    const id = await addHosting(3);
    await addHosting(3, { status: "APPROVED", profileId: 91, from: 5, to: 8 });
    const r = await extend(id, { expectedTo: day(6) });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ROOM_BOOKED");
    expect(r.body.messageAr).toContain(dmy(5));
    expect(await endOf(id)).toBe(`${day(3)}T00:00:00.000Z`);
    // Leaving on the day the others arrive is fine.
    expect((await extend(id, { expectedTo: day(5) })).status).toBe(200);

    const other = await addHosting(4);
    await q(
      `INSERT INTO taal_housing.reservations
         (room_id, first_name, last_name, check_in_date, check_out_date, status)
       VALUES (4, 'Mona', 'Ali', $1, $2, 'UPCOMING')`,
      [day(4), day(7)],
    );
    const res = await extend(other, { expectedTo: day(6) });
    expect(res.body.code).toBe("ROOM_BOOKED");
    expect(res.body.messageAr).toContain("Mona Ali");
  });

  it("counts a request still being signed for the room", async () => {
    const id = await addHosting(5);
    await addRequest("T-1", {
      roomId: 5,
      from: 4,
      to: 6,
      status: "in_signing",
    });
    const r = await extend(id, { expectedTo: day(6) });
    expect(r.body.code).toBe("ROOM_BOOKED");
    expect(r.body.messageAr).toContain("T-1");
  });

  it("refuses when the host has another hosting in the extra days", async () => {
    const id = await addHosting(6, { profileId: 60 });
    await addHosting(7, { profileId: 60, status: "APPROVED", from: 4, to: 6 });
    const r = await extend(id, { expectedTo: day(6) });
    expect(r.body.code).toBe("HOST_BUSY");
  });

  it("asks before passing the visit limit, and leaves the signed request alone", async () => {
    const id = await addHosting(8);
    await addRequest("T-2", {
      roomId: 8,
      hostingId: id,
      from: -2,
      to: 3,
      status: "approved",
    });
    const r = await extend(id, { expectedTo: day(6) });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      code: "OVER_MAX_NIGHTS",
      nights: 8,
      maxNights: 7,
    });
    const ok = await extend(id, { expectedTo: day(6), overMaxNights: true });
    expect(ok.status).toBe(200);
    const [req] = await q(
      "SELECT to_date::text AS to_date, consumed_days FROM public.hosting_requests WHERE request_number = 'T-2'",
    );
    expect(req).toEqual({ to_date: day(3), consumed_days: 5 });
  });

  it("edit: refuses new nights that someone else has booked", async () => {
    const id = await addHosting(9);
    await addHosting(9, { status: "APPROVED", profileId: 92, from: 5, to: 8 });
    const r = await edit(id, { from: -2, to: 6 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ROOM_BOOKED");
    expect(r.body.messageAr).toContain(dmy(5));
    expect(await endOf(id)).toBe(`${day(3)}T00:00:00.000Z`);
    expect((await edit(id, { from: -2, to: 5 })).status).toBe(200);
    expect(await endOf(id)).toBe(`${day(5)}T00:00:00.000Z`);
  });

  it("edit: checks an earlier start too", async () => {
    const id = await addHosting(10, { status: "APPROVED", from: 4, to: 6 });
    await q(
      `INSERT INTO taal_housing.reservations
         (room_id, first_name, last_name, check_in_date, check_out_date, status)
       VALUES (10, 'Mona', 'Ali', $1, $2, 'UPCOMING')`,
      [day(1), day(3)],
    );
    const r = await edit(id, { from: 2, to: 6 });
    expect(r.body.code).toBe("ROOM_BOOKED");
    expect(r.body.messageAr).toContain("Mona Ali");
    expect((await edit(id, { from: 3, to: 6 })).status).toBe(200);
  });

  it("edit: notes and a shorter stay save even when two hostings already overlap", async () => {
    const id = await addHosting(11);
    await addHosting(11, { profileId: 93 });
    const r = await edit(id, { from: -2, to: 3, notes: "ملاحظة" });
    expect(r.status).toBe(200);
    expect(r.body.notes).toBe("ملاحظة");
    expect((await edit(id, { from: -2, to: 2 })).status).toBe(200);
  });

  it("edit: a new room must be free for the whole stay", async () => {
    const id = await addHosting(12, { status: "APPROVED", from: 1, to: 4 });
    await addHosting(13, { status: "APPROVED", from: 3, to: 7 });
    const r = await edit(id, { from: 1, to: 4, roomId: 13 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ROOM_BOOKED");
    const ok = await edit(id, { from: 1, to: 4, roomId: 14 });
    expect(ok.status).toBe(200);
    expect(ok.body.roomId).toBe(14);
    expect((await edit(id, { roomId: null })).status).toBe(200);
  });

  it("edit: a finished hosting's dates can still be corrected", async () => {
    const id = await addHosting(15, { status: "COMPLETED", from: -5, to: 0 });
    await addHosting(15, { profileId: 94, from: 0, to: 4 });
    expect((await edit(id, { from: -5, to: 1 })).status).toBe(200);
  });
});
