/**
 * A hosting request from creation to the Guest Hosting page, over HTTP against
 * a throwaway Postgres database: who is told at each signature, what their
 * bell shows, and where the approved request ends up.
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
import { cairoToday } from "../../validation/field-rules.js";

let authUser: any;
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
const { broadcastToProperty, notifyUsers, sendWhatsApp } = vi.hoisted(() => ({
  broadcastToProperty: vi.fn(),
  notifyUsers: vi.fn(),
  sendWhatsApp: vi.fn(async () => ({ sent: false })),
}));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty, notifyUsers }));
vi.mock("../../lib/whatsapp/send.js", () => ({
  sendWhatsAppMessageSafe: sendWhatsApp,
}));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

const TAAL = 1;
const WAHA = 2;
const day = (n: number) => {
  const d = new Date(`${cairoToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!ADMIN_URL)("signing a hosting request", () => {
  let server: Server;
  let base: string;
  let adminDb: any;
  let db: any;
  let dbName: string;
  const users: Record<string, any> = {};

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  /** One API call as `who`, with the session opened on their home hotel. */
  const as = async (
    who: string,
    method: string,
    url: string,
    body?: unknown,
  ) => {
    authUser = users[who];
    const r = await fetch(`${base}/api${url}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  const addUser = async (
    name: string,
    over: {
      job?: string;
      roles?: string[];
      hotels: number[];
      phone?: string;
      status?: string;
    },
  ) => {
    const roles = over.roles ?? ["manager"];
    const [row] = await q(
      `INSERT INTO public.users
         (username, password_hash, roles, job_title, property_id, property_ids,
          status, phone)
       VALUES ($1, 'x', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        name,
        roles,
        over.job ?? null,
        over.hotels[0],
        over.hotels,
        over.status ?? "active",
        over.phone ?? null,
      ],
    );
    await q(
      "INSERT INTO public.user_signatures (user_id, signature_image_url) VALUES ($1, 'sig')",
      [row.id],
    );
    users[name] = {
      id: row.id,
      username: name,
      jobTitle: over.job ?? "",
      roles,
      propertyId: over.hotels[0],
      propertyIds: over.hotels,
      isSystemAdmin: roles.includes("super_admin"),
      permissions: ["hosting_requests.view", "guest_hosting.view"],
    };
  };
  const addProfile = async (schema: string, code: string) =>
    q(
      `INSERT INTO ${schema}.profiles
         (profile_id, first_name, last_name, national_id, hire_date, level,
          gender, department, job_title, status)
       VALUES ($1, 'Host', $1, $1, '2020-01-01', '4', 'M', 'IT', 'IT', 'ACTIVE')`,
      [code],
    );

  let next = 0;
  /** A request of a new employee, 10 days ahead; returns its number. */
  const create = async (
    over: {
      clock?: string;
      visit?: number;
      from?: number;
      to?: number;
      room?: number;
    } = {},
  ) => {
    const clock = over.clock ?? `E${++next}`;
    if (!over.clock) await addProfile("taal_housing", clock);
    const r = await as("clerk", "POST", `/hosting-requests?propertyId=1`, {
      hotelId: TAAL,
      visitHotelId: over.visit ?? TAAL,
      clockNumber: clock,
      numberOfRooms: 1,
      familyMembersCount: 2,
      fromDate: day(over.from ?? 10),
      toDate: day(over.to ?? 13),
      consumedDays: 3,
      assignedRoomId: over.room,
    });
    return { ...r, clock, number: r.body.data?.requestNumber as string };
  };
  const edit = (number: string, from: number, to: number, over = {}) =>
    as("clerk", "PUT", `/hosting-requests/${number}`, {
      numberOfRooms: 1,
      familyMembersCount: 2,
      fromDate: day(from),
      toDate: day(to),
      consumedDays: to - from,
      ...over,
    });
  const addRoom = async (number: string): Promise<number> =>
    (
      await q(
        `INSERT INTO taal_housing.rooms (room_number, capacity, status)
         VALUES ($1, 4, 'available') RETURNING id`,
        [number],
      )
    )[0].id;
  const sign = (who: string, number: string) =>
    as(who, "POST", `/hosting-requests/${number}/sign`, { comment: "" });

  const bell = async (who: string, hotel: number | string) =>
    (
      await as(who, "GET", `/notifications?propertyId=${hotel}`)
    ).body.notifications.filter((n: any) =>
      n.type.includes("HOSTING"),
    ) as any[];
  const guestHosting = async (hotel: number, clock: string) =>
    (
      await as("admin", "GET", `/hostings?propertyId=${hotel}`)
    ).body.data.filter((h: any) => h.profile?.profileId === clock) as any[];

  /** Who got a personal notice with this Arabic title. */
  const told = (titleAr: string) =>
    notifyUsers.mock.calls
      .filter(([, e]) => e.data.titleAr === titleAr)
      .flatMap(([ids]) => [...ids])
      .map((id) => Object.values(users).find((u) => u.id === id).username);

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    adminDb = await connect(ADMIN_URL!);
    dbName = `host_sign_${randomBytes(4).toString("hex")}`;
    await adminDb.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties
               (id serial PRIMARY KEY, name text, display_name text, code text,
                status text DEFAULT 'active', schema_name text);
             INSERT INTO public.properties (name, code, schema_name)
             VALUES ('Taal', 'T', 'taal_housing'), ('Waha', 'W', 'el_waha_new');
             CREATE SCHEMA taal_housing;
             CREATE SCHEMA el_waha_new;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
    for (const schema of ["taal_housing", "el_waha_new"]) {
      await q(`DELETE FROM ${schema}.settings`);
      await q(`INSERT INTO ${schema}.settings DEFAULT VALUES`);
    }

    // The posts are job titles, as the Users page saves them. The HR manager's
    // home hotel is Waha; Taal is one of their other hotels.
    await addUser("clerk", { hotels: [TAAL, WAHA] });
    await addUser("housing", { job: "housing_manager", hotels: [TAAL] });
    await addUser("hr", {
      job: "hr_manager",
      hotels: [WAHA, TAAL],
      phone: "0100",
    });
    await addUser("accounts", { job: "accounts_manager", hotels: [TAAL] });
    await addUser("hr_waha", { job: "hr_manager", hotels: [WAHA] });
    await addUser("hr_gone", {
      job: "hr_manager",
      hotels: [TAAL],
      status: "inactive",
    });
    await addUser("admin", { roles: ["super_admin"], hotels: [TAAL] });

    const app = express();
    app.use(express.json());
    app.use((req: any, _res, nextFn) => {
      req.session = {
        userId: authUser.id,
        username: authUser.username,
        propertyId: authUser.propertyId,
        userRole: authUser.roles[0],
        isSystemAdmin: authUser.isSystemAdmin,
      };
      nextFn();
    });
    app.use("/api", (await import("../hosting-requests/index.js")).default);
    app.use("/api", (await import("../hostings.js")).default);
    app.use("/api", (await import("../notifications.js")).default);
    app.use("/api", (await import("../rooms.js")).default);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server?.close();
    await db?.end().catch(() => {});
    if (adminDb) {
      await adminDb
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
      await adminDb.end().catch(() => {});
    }
  });

  beforeEach(() => {
    notifyUsers.mockClear();
    broadcastToProperty.mockClear();
    sendWhatsApp.mockClear();
  });

  it("tells each signer in turn, then lists the hosting ready to house", async () => {
    const { number, clock, body } = await create();
    expect(body.waitingWithNoSigner).toBeNull();
    expect(told("طلب زيارة عائلية جديد")).toEqual(["housing"]);
    expect((await bell("housing", TAAL))[0].titleAr).toBe(
      "طلب استضافة في انتظار توقيعك",
    );
    expect(await bell("hr", TAAL)).toEqual([]);

    // Out of turn.
    expect((await sign("hr", number)).status).toBe(403);

    expect((await sign("housing", number)).status).toBe(200);
    // Not the HR manager of another hotel, nor the switched-off account.
    expect(told("في انتظار توقيعك")).toEqual(["hr"]);
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    // The bell shows it even while HR looks at their other hotel.
    for (const hotel of [TAAL, WAHA]) {
      const [alert] = await bell("hr", hotel);
      expect(alert.descriptionAr).toContain(number);
      expect(alert.targetUrl).toBe(`/hosting-requests/${number}`);
    }
    expect(await bell("housing", TAAL)).toEqual([]);
    expect(await bell("hr_waha", WAHA)).toEqual([]);

    notifyUsers.mockClear();
    expect((await sign("hr", number)).status).toBe(200);
    expect(told("في انتظار توقيعك")).toEqual(["accounts"]);

    broadcastToProperty.mockClear();
    const last = await sign("accounts", number);
    expect(last.body.data.status).toBe("approved");
    expect(last.body.guestHosting).toMatchObject({
      status: "created",
      propertyId: TAAL,
    });
    expect(told("تمت الموافقة على طلب الاستضافة")).toEqual(["clerk"]);
    // Open Guest Hosting pages and bells reload.
    expect(broadcastToProperty).toHaveBeenCalledWith(
      TAAL,
      expect.objectContaining({ module: "accommodation" }),
    );

    const [hosting] = await guestHosting(TAAL, clock);
    expect(hosting).toMatchObject({ status: "APPROVED", guestsCount: 2 });
    expect(last.body.data.guestHostingId).toBe(hosting.id);
    expect((await bell("housing", TAAL)).map((n) => n.type)).toEqual([
      "APPROVED_HOSTING",
    ]);

    // Give it a room and check the guests in.
    const [room] = await q(
      `INSERT INTO taal_housing.rooms (room_number, capacity, status)
       VALUES ('301', 4, 'available') RETURNING id`,
    );
    const set = await as(
      "admin",
      "PATCH",
      `/hostings/${hosting.id}?propertyId=1`,
      { roomId: room.id },
    );
    expect(set.status).toBe(200);
    const checkin = await as(
      "admin",
      "POST",
      `/hostings/${hosting.id}/checkin?propertyId=1`,
      { actualCheckIn: day(0) },
    );
    expect(checkin.body.status).toBe("ACTIVE");
    expect(await bell("housing", TAAL)).toEqual([]);

    // They leave a room that needs cleaning, not one ready for others.
    const left = await as(
      "admin",
      "POST",
      `/hostings/${hosting.id}/checkout?propertyId=1`,
    );
    expect(left.status).toBe(200);
    expect(
      await q(
        "SELECT status, current_occupancy FROM taal_housing.rooms WHERE id = $1",
        [room.id],
      ),
    ).toEqual([{ status: "dirty", current_occupancy: 0 }]);
  });

  it("puts a visit to another hotel on that hotel's page and says which", async () => {
    const { status, number, clock } = await create({ visit: WAHA });
    expect(status).toBe(201);
    await sign("housing", number);
    await sign("hr", number);
    const last = await sign("accounts", number);
    expect(last.body.guestHosting.propertyId).toBe(WAHA);
    expect(last.body.data.guestHostingPropertyId).toBe(WAHA);
    expect(await guestHosting(TAAL, clock)).toEqual([]);
    expect(await guestHosting(WAHA, clock)).toHaveLength(1);
  });

  it("says why when the host has left the profiles, and can finish later", async () => {
    const { number, clock } = await create();
    await sign("housing", number);
    await sign("hr", number);
    await q("DELETE FROM taal_housing.profiles WHERE profile_id = $1", [clock]);
    const last = await sign("accounts", number);
    expect(last.status).toBe(200);
    expect(last.body.data).toMatchObject({
      status: "approved",
      guestHostingId: null,
    });
    expect(last.body.guestHosting.status).toBe("host_missing");
    expect(last.body.guestHosting.messageAr).toContain(clock);

    const send = () =>
      as("admin", "POST", `/hosting-requests/${number}/create-guest-hosting`);
    const refused = await send();
    expect(refused.status).toBe(404);
    expect(refused.body.messageAr).toContain(clock);

    await addProfile("taal_housing", clock);
    expect((await send()).status).toBe(200);
    expect(await guestHosting(TAAL, clock)).toHaveLength(1);
    // Never twice.
    expect((await send()).status).toBe(409);
    expect(await guestHosting(TAAL, clock)).toHaveLength(1);
  });

  it("still lists a request approved after its dates", async () => {
    const { number, clock } = await create({ from: -20, to: -17 });
    await sign("housing", number);
    await sign("hr", number);
    await sign("accounts", number);
    const [hosting] = await guestHosting(TAAL, clock);
    expect(hosting.status).toBe("APPROVED");
    expect(hosting.expectedTo.slice(0, 10)).toBe(day(-17));
  });

  it("refuses a request for someone who is not in the profiles", async () => {
    const r = await create({ clock: "NOBODY" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("HOST_NOT_FOUND");
  });

  it("houses after the last signature of a two-step policy", async () => {
    const step = (stepOrder: number, roleRequired: string) => ({
      stepOrder,
      roleRequired,
      labelAr: roleRequired,
      labelEn: roleRequired,
    });
    await q(
      "UPDATE taal_housing.settings SET hosting_request_signature_policy = $1",
      [JSON.stringify([step(1, "housing_manager"), step(2, "hr_manager")])],
    );
    const { number, clock } = await create();
    await sign("housing", number);
    expect((await sign("hr", number)).body.data.status).toBe("approved");
    expect(await guestHosting(TAAL, clock)).toHaveLength(1);
    await q(
      "UPDATE taal_housing.settings SET hosting_request_signature_policy = '[]'",
    );
  });

  it("warns when nobody holds the next post", async () => {
    await q(
      "UPDATE public.users SET job_title = NULL WHERE username = 'accounts'",
    );
    const { number } = await create();
    await sign("housing", number);
    const r = await sign("hr", number);
    expect(r.status).toBe(200);
    expect(r.body.waitingWithNoSigner.labelEn).toContain("Accounts");
    // The admin still sees it in the bell of this hotel, and in All Properties.
    for (const hotel of [TAAL, "all"])
      expect(
        (await bell("admin", hotel)).some((n) =>
          n.description?.includes(number),
        ),
      ).toBe(true);
    await q(
      "UPDATE public.users SET job_title = 'accounts_manager' WHERE username = 'accounts'",
    );
  });

  it("tells the requester about a rejection", async () => {
    const { number } = await create();
    const r = await as(
      "housing",
      "POST",
      `/hosting-requests/${number}/reject`,
      {
        reason: "no room",
      },
    );
    expect(r.body.data.status).toBe("rejected");
    expect(told("تم رفض طلب الاستضافة")).toEqual(["clerk"]);
  });

  it("goes back for signing once a returned request is edited", async () => {
    const { number, clock } = await create();
    const back = await as(
      "housing",
      "POST",
      `/hosting-requests/${number}/reback`,
      { reason: "wrong dates" },
    );
    expect(back.body.data).toMatchObject({
      status: "returned",
      creatorName: "clerk",
    });
    expect(told("تم إرجاع طلب الاستضافة")).toEqual(["clerk"]);
    const counts = async () =>
      (await as("clerk", "GET", "/hosting-requests/counts?propertyId=1")).body
        .data.returned;
    expect(await counts()).toBe(1);
    expect((await sign("housing", number)).status).toBe(400);

    notifyUsers.mockClear();
    const edit = await as("clerk", "PUT", `/hosting-requests/${number}`, {
      numberOfRooms: 1,
      familyMembersCount: 3,
      fromDate: day(11),
      toDate: day(14),
      consumedDays: 3,
    });
    expect(edit.body).toMatchObject({
      resubmitted: true,
      waitingWithNoSigner: null,
    });
    expect(told("أُعيد إرسال طلب الزيارة بعد التعديل")).toEqual(["housing"]);
    expect(await counts()).toBe(0);
    const { body } = await as("clerk", "GET", `/hosting-requests/${number}`);
    expect(body.data).toMatchObject({
      status: "in_signing",
      rejectionReason: null,
      rejectedAtStep: null,
    });

    // Whoever returned it can sign it now, and the rest follows as usual.
    expect(
      (await bell("housing", TAAL)).some((n) =>
        n.descriptionAr?.includes(number),
      ),
    ).toBe(true);
    expect((await sign("housing", number)).status).toBe(200);
    expect((await sign("hr", number)).status).toBe(200);
    expect((await sign("accounts", number)).body.data.status).toBe("approved");
    expect((await guestHosting(TAAL, clock))[0].guestsCount).toBe(3);
  });

  it("keeps the reason at every return: HR to Housing, Housing to the clerk", async () => {
    const { number } = await create();
    const giveBack = (who: string, reason: string) =>
      as(who, "POST", `/hosting-requests/${number}/reback`, { reason });
    const seenBy = async (who: string) =>
      (await as(who, "GET", `/hosting-requests/${number}`)).body.data;

    // The first signer returns it to the clerk, who edits and sends it again.
    expect((await giveBack("housing", "wrong dates")).status).toBe(200);
    expect(await seenBy("clerk")).toMatchObject({
      status: "returned",
      rejectedAtStep: 1,
      rejectionReason: "wrong dates",
    });
    const edit = await as("clerk", "PUT", `/hosting-requests/${number}`, {
      numberOfRooms: 1,
      familyMembersCount: 2,
      fromDate: day(11),
      toDate: day(13),
      consumedDays: 2,
    });
    expect(edit.body.resubmitted).toBe(true);
    expect((await sign("housing", number)).status).toBe(200);

    // HR returns it one step: Housing is told, and reads the reason on the
    // request until they sign it again.
    notifyUsers.mockClear();
    expect((await giveBack("hr", "check the room")).status).toBe(200);
    expect(told("تم إرجاع طلب الاستضافة")).toEqual(["housing"]);
    expect(await seenBy("housing")).toMatchObject({
      status: "in_signing",
      currentStepOrder: 1,
      rejectedAtStep: 2,
      rejectionReason: "check the room",
    });

    // Housing can pass it on to the clerk, with a reason of their own.
    expect((await giveBack("housing", "change the room")).status).toBe(200);
    expect(await seenBy("clerk")).toMatchObject({
      status: "returned",
      rejectedAtStep: 1,
      rejectionReason: "change the room",
    });
  });

  it("does not notify again when a request in signing is edited", async () => {
    const { number } = await create();
    notifyUsers.mockClear();
    const edit = await as("clerk", "PUT", `/hosting-requests/${number}`, {
      numberOfRooms: 1,
      familyMembersCount: 2,
      fromDate: day(10),
      toDate: day(12),
      consumedDays: 2,
    });
    expect(edit.body.resubmitted).toBe(false);
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it("lists and counts the hotel on screen, not the session's", async () => {
    // HR's session is on Waha, which has no requests of its own.
    const onScreen = async (hotel: number) => {
      const list = await as(
        "hr",
        "GET",
        `/hosting-requests?propertyId=${hotel}`,
      );
      const counts = await as(
        "hr",
        "GET",
        `/hosting-requests/counts?propertyId=${hotel}`,
      );
      return [list.body.pagination.total, counts.body.data.total];
    };
    const [total, count] = await onScreen(TAAL);
    expect(total).toBeGreaterThan(0);
    expect(count).toBe(total);
    expect(await onScreen(WAHA)).toEqual([0, 0]);
  });

  it("gives a room to one visit at a time, and refuses an unknown room", async () => {
    const unknown = await create({ room: 999_999 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe("ROOM_NOT_FOUND");

    const room = await addRoom("401");
    expect((await create({ room, from: 10, to: 13 })).status).toBe(201);
    const clash = await create({ room, from: 12, to: 14 });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("ROOM_BOOKED");
    // Arriving on the day the others leave is fine.
    expect((await create({ room, from: 13, to: 15 })).status).toBe(201);
  });

  it("looks a room up for the nights asked about, in its own hotel", async () => {
    const room = await addRoom("402");
    // The other hotel has a room with the same id.
    await q(
      "INSERT INTO el_waha_new.rooms (id, room_number, capacity) VALUES ($1, '402', 4)",
      [room],
    );
    const { number } = await create({ room, from: 10, to: 13 });
    const [{ id }] = await q(
      "SELECT id FROM public.hosting_requests WHERE request_number = $1",
      [number],
    );
    const look = async (hotel: number, from: number, to: number, more = "") =>
      (
        await as(
          "clerk",
          "GET",
          `/rooms/by-number?number=402&propertyId=${hotel}&from=${day(from)}&to=${day(to)}${more}`,
        )
      ).body;
    expect((await look(TAAL, 11, 12)).bookedPeriod.ar).toContain(
      day(10).split("-").reverse().join("/"),
    );
    expect(await look(TAAL, 40, 43)).toMatchObject({
      id: room,
      isOccupied: false,
      bookedPeriod: null,
    });
    expect((await look(WAHA, 11, 12)).bookedPeriod).toBeNull();
    // A request being edited does not hold its own room.
    expect(
      (await look(TAAL, 11, 12, `&exceptRequestId=${id}`)).bookedPeriod,
    ).toBeNull();
    const missing = await as(
      "clerk",
      "GET",
      "/rooms/by-number?number=9999&propertyId=1",
    );
    expect(missing.status).toBe(404);
  });

  it("holds an edit to the rules of a new request", async () => {
    const first = await create();
    const { number } = await create({
      clock: first.clock,
      from: 110,
      to: 113,
    });
    expect((await edit(number, 110, 120)).body.code).toBe("OVER_MAX_NIGHTS");
    expect((await edit(number, 12, 15)).body.code).toBe("DUPLICATE_VISIT");
    expect((await edit(number, 50, 53)).body.code).toBe("VISIT_TOO_SOON");
    const sameDay = await edit(number, 110, 110);
    expect(sameDay.status).toBe(400);
    expect(sameDay.body.message).toContain("ليلة واحدة");
    const { body } = await as("clerk", "GET", `/hosting-requests/${number}`);
    expect(body.data.consumedDays).toBe(3);

    expect((await edit(number, 111, 114)).status).toBe(200);
  });

  it("changes the room of a request until the guests are on Guest Hosting", async () => {
    const taken = await addRoom("403");
    const free = await addRoom("404");
    await create({ room: taken });
    const { number } = await create();
    const clash = await edit(number, 10, 13, { assignedRoomId: taken });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("ROOM_BOOKED");
    expect((await edit(number, 10, 13, { assignedRoomId: free })).status).toBe(
      200,
    );
    // Leaving the room out keeps it; another hotel needs a room of its own.
    expect((await edit(number, 10, 12)).status).toBe(200);
    const { body } = await as("clerk", "GET", `/hosting-requests/${number}`);
    expect(body.data.assignedRoomNumber).toBe("404");
    expect((await edit(number, 10, 12, { visitHotelId: WAHA })).body.code).toBe(
      "ROOM_REQUIRED",
    );

    for (const who of ["housing", "hr", "accounts"]) await sign(who, number);
    const late = await as("admin", "PUT", `/hosting-requests/${number}`, {
      numberOfRooms: 1,
      familyMembersCount: 2,
      fromDate: day(10),
      toDate: day(12),
      consumedDays: 2,
      assignedRoomId: taken,
    });
    expect(late.body.code).toBe("ALREADY_IN_GUEST_HOSTING");
  });
});
