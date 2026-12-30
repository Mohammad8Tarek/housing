/**
 * HR Link over HTTP against a throwaway Postgres database: the key, the
 * bridge's two calls, the review and what saving changes.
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

const logActivity = vi.fn(async (_entry: any) => {});
vi.mock("../../lib/activity-logger.js", () => ({ logActivity }));
vi.mock("../../lib/websocket.js", () => ({ broadcastToProperty: vi.fn() }));
// Hashing a password per new profile runs after the answer; not under test.
vi.mock("../../lib/portal-accounts.js", () => ({
  ensureProfilePortalAccount: vi.fn(async () => {}),
}));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

const person = (code: string, over: object = {}) => ({
  EmployeeCode: code,
  Name: `Samir Nabil Fathy`,
  Arabic_Name: "سمير نبيل فتحي",
  LocationName: "White Hills",
  DepartmentName: "Kitchen",
  PositionName: "Cook",
  LevelCode: 4,
  HiringDate: "/Date(1388527200000)/",
  // HR sends numbers here.
  Active: 1,
  Secret: "secret",
  ...over,
});

/** Who is asking: as the session middleware would leave them. */
const root = { username: "t", roles: ["super_admin"] };
const someone = (...permissions: string[]) => ({
  username: "clerk",
  roles: ["receptionist"],
  permissions,
});

describe.skipIf(!ADMIN_URL)("HR Link", () => {
  let server: Server;
  let base: string;
  let adminDb: any;
  let db: any;
  let dbName: string;
  let key: string;
  let sourceId: number;
  let user: { username: string; roles: string[] } & Record<string, unknown> =
    root;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;
  const call = async (
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const r = await fetch(`${base}/api/hr-link${url}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const bridge = (method: string, url: string, body?: unknown, k = key) =>
    call(method, `/bridge${url}`, body, { "x-hr-link-key": k });
  const account = (over: object = {}) => ({
    propertyId: 1,
    url: "http://hr.example.com/Login",
    username: "reader",
    password: "hr-pass-1",
    branch: "7",
    ...over,
  });
  const newKey = async (propertyId = 1) =>
    (await call("POST", "/key", { propertyId })).body.apiKey as string;
  /** Asks for employees, answers as the bridge would, returns the request. */
  const read = async (employees: object[]): Promise<number> => {
    await bridge("GET", "/next");
    const { body } = await call("POST", "/read", {
      propertyId: 1,
      kind: "ALL",
      sourceId,
    });
    expect((await bridge("GET", "/next")).body.request).toMatchObject({
      id: body.id,
      kind: "ALL",
    });
    const sent = await bridge("POST", "/result", {
      requestId: body.id,
      employees,
    });
    expect(sent.status).toBe(200);
    return body.id;
  };
  const review = async (id: number, query = "") =>
    (await call("GET", `/read/${id}?propertyId=1${query}`)).body;
  const apply = async (requestId: number, over: object = {}) =>
    (
      await call("POST", "/apply", {
        propertyId: 1,
        requestId,
        addNew: true,
        updateExisting: true,
        ...over,
      })
    ).body;
  const saved = async (code: string) =>
    (
      await q("SELECT * FROM taal_housing.profiles WHERE profile_id = $1", [
        code,
      ])
    )[0];

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    adminDb = await connect(ADMIN_URL!);
    dbName = `hr_link_${randomBytes(4).toString("hex")}`;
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

    const { errorHandler } = await import("../../middlewares/error-handler.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.session = { userId: 1, username: user.username };
      req.authUser = user;
      next();
    });
    app.use(
      "/api/hr-link/bridge",
      (await import("../hr-link-bridge.js")).default,
    );
    app.use("/api/hr-link", (await import("../hr-link.js")).default);
    app.use(errorHandler);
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

  it("accepts the newest key only, and stores no key", async () => {
    const old = await newKey();
    key = await newKey();
    expect((await bridge("GET", "/next", undefined, old)).status).toBe(401);
    expect((await bridge("GET", "/next", undefined, "")).status).toBe(401);
    expect((await bridge("GET", "/next")).status).toBe(200);
    expect(JSON.stringify(await q("SELECT * FROM hr_link"))).not.toContain(key);
    const logged = logActivity.mock.calls.map(
      ([{ req: _req, ...entry }]) => entry,
    );
    expect(logged).toHaveLength(2);
    expect(JSON.stringify(logged)).not.toContain(key);
  });

  it("keeps the HR password encrypted, and never sends it to a browser", async () => {
    const source = { ...account(), label: "Main", isActive: true };
    const added = await call("POST", "/sources", source);
    expect(added.status).toBe(201);
    sourceId = added.body.id;
    const { body } = await call("GET", "/status?propertyId=1");
    expect(body.sources).toEqual([
      expect.objectContaining({
        id: sourceId,
        label: "Main",
        url: "http://hr.example.com",
        hasPassword: true,
      }),
    ]);
    const stored = await q("SELECT * FROM hr_link_sources");
    for (const text of [JSON.stringify(body), JSON.stringify(stored)])
      expect(text).not.toContain("hr-pass-1");
    expect(JSON.stringify(body)).not.toContain(stored[0].password_enc);

    // Kept when left out, but only for the same address and user.
    const { password: _password, ...rest } = source;
    const put = (over: object) =>
      call("PUT", `/sources/${sourceId}`, { ...rest, ...over });
    expect((await put({ branch: "8" })).status).toBe(200);
    for (const over of [
      { url: "http://elsewhere.example.com" },
      { username: "other" },
    ]) {
      expect((await put(over)).body.code).toBe("PASSWORD_NEEDED");
      expect(
        (
          await call("POST", "/read", {
            ...account({ password: undefined, ...over }),
            kind: "TEST",
            sourceId,
          })
        ).body.code,
      ).toBe("PASSWORD_NEEDED");
    }
    expect((await put({ url: "file:///etc/passwd" })).status).toBe(400);
    // Another hotel can neither change it nor read with it.
    expect((await put({ propertyId: 2 })).status).toBe(404);
    // But the same branch can be a source of any hotel, next to others.
    for (const over of [{ propertyId: 2 }, { label: "Other", branch: "9" }])
      expect(
        (await call("POST", "/sources", { ...source, ...over })).status,
      ).toBe(201);
    expect(
      (await call("GET", "/status?propertyId=1")).body.sources,
    ).toHaveLength(2);
    expect(
      (await call("GET", "/status?propertyId=2")).body.sources,
    ).toHaveLength(1);
  });

  it("tests an account that is not saved, through the bridge", async () => {
    await bridge("GET", "/next");
    const start = (over: object) =>
      call("POST", "/read", { ...account(over), kind: "TEST" });
    const { id } = (await start({ password: "hr-pass-2" })).body;
    expect(
      JSON.stringify(await q("SELECT account FROM hr_link_requests")),
    ).not.toContain("hr-pass-2");
    expect((await bridge("GET", "/next")).body.request).toEqual({
      id,
      propertyId: 1,
      kind: "TEST",
      employeeCode: null,
      source: {
        url: "http://hr.example.com",
        username: "reader",
        password: "hr-pass-2",
        branch: "7",
      },
    });
    expect(
      (await q("SELECT account FROM hr_link_requests WHERE id = $1", [id]))[0]
        .account,
    ).toBeNull();
    const test = { total: 605, locations: ["White Hills"] };
    await bridge("POST", "/result", { requestId: id, test });
    expect(await review(id)).toEqual({ status: "DONE", kind: "TEST", ...test });
    expect(
      (
        await call("POST", "/apply", {
          propertyId: 1,
          requestId: id,
          addNew: true,
          updateExisting: true,
        })
      ).status,
    ).toBe(404);

    const second = (await start({ branch: "" })).body.id;
    await bridge("GET", "/next");
    const offered = [{ name: "Main", number: "7" }];
    await bridge("POST", "/result", {
      requestId: second,
      errorCode: "HR_BRANCH",
      branches: offered,
    });
    expect(await review(second)).toEqual({
      status: "FAILED",
      errorCode: "HR_BRANCH",
      branches: offered,
    });
  });

  it("opens only a saved source's own site, and nothing internal", async () => {
    const reach = (id: number, propertyId = 1) =>
      call("POST", `/sources/${id}/reach`, { propertyId });
    expect((await reach(sourceId, 2)).status).toBe(404);
    const { id } = (
      await call("POST", "/sources", {
        ...account({ url: "http://127.0.0.1:1" }),
        label: "Inside",
        isActive: false,
      })
    ).body;
    const { site, secure } = (await reach(id)).body;
    expect(site.outcome).toBe("INTERNAL_ADDRESS");
    expect(secure.outcome).toBe("INTERNAL_ADDRESS");
  });

  it("does not ask a bridge that is off", async () => {
    await q("UPDATE hr_link SET last_seen_at = now() - interval '1 hour'");
    const r = await call("POST", "/read", {
      propertyId: 1,
      kind: "ALL",
      sourceId,
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("BRIDGE_OFFLINE");
    expect((await bridge("GET", "/next")).body.request).toBeNull();
  });

  it("lets the person's own browser read, with no bridge running", async () => {
    const asked = await call("POST", "/read", {
      propertyId: 1,
      kind: "ONE",
      sourceId,
      employeeCode: "50007",
      inBrowser: true,
    });
    expect(asked.status).toBe(201);
    const { id } = asked.body;
    expect(asked.body).toEqual({
      id,
      kind: "ONE",
      employeeCode: "50007",
      source: {
        url: "http://hr.example.com",
        username: "reader",
        password: "hr-pass-1",
        branch: "8",
      },
    });
    // Nothing of the account stays, and the bridge does not read it as well.
    expect(
      (await q("SELECT account FROM hr_link_requests WHERE id = $1", [id]))[0]
        .account,
    ).toBeNull();
    expect((await bridge("GET", "/next")).body.request).toBeNull();
    expect((await review(id)).status).toBe("RUNNING");

    const answer = (body: object, propertyId = 1) =>
      call("POST", `/read/${id}/answer`, { propertyId, ...body });
    const employees = [person("50007")];
    expect((await answer({ employees }, 2)).status).toBe(409);
    expect((await answer({ employees })).status).toBe(200);
    expect((await answer({ employees: [] })).status).toBe(409);
    expect((await review(id)).data).toEqual([
      expect.objectContaining({ code: "50007" }),
    ]);
  });

  it("gives each permission its own part, and the password to few", async () => {
    const as = async <T>(who: typeof user, work: () => Promise<T>) => {
      user = who;
      try {
        return await work();
      } finally {
        user = root;
      }
    };
    const ask = (over: object = {}) =>
      call("POST", "/read", {
        propertyId: 1,
        kind: "ONE",
        sourceId,
        employeeCode: "50007",
        inBrowser: true,
        ...over,
      });
    const others = (await ask()).body.id;

    await as(someone("hr_link.lookup"), async () => {
      const status = (await call("GET", "/status?propertyId=1")).body;
      expect(status.mayUseAccount).toBe(false);
      expect(status.sources[0]).toMatchObject({ id: sourceId, username: "" });
      // Only the address: their browser reads with their own HR sign-in.
      const asked = await ask();
      expect(asked.body.source).toEqual({ url: "http://hr.example.com" });
      expect(JSON.stringify(asked.body)).not.toContain("hr-pass-1");
      const { id } = asked.body;
      const answered = await call("POST", `/read/${id}/answer`, {
        propertyId: 1,
        errorCode: "HR_SIGN_IN_FIRST",
      });
      expect(answered.status).toBe(200);
      expect(await review(id)).toMatchObject({
        status: "FAILED",
        errorCode: "HR_SIGN_IN_FIRST",
      });
      // What somebody else asked for is theirs.
      expect((await review(others)).code).toBe("NOT_FOUND");
      const refused = await Promise.all([
        ask({ kind: "ALL" }),
        ask({ ...account(), kind: "TEST" }),
        call("POST", "/sources", { ...account(), label: "X", isActive: true }),
        call("DELETE", `/sources/${sourceId}?propertyId=1`),
        call("POST", "/key", { propertyId: 1 }),
        call("POST", "/apply", {
          propertyId: 1,
          requestId: others,
          addNew: true,
          updateExisting: true,
        }),
      ]);
      expect(refused.map((r) => r.status)).toEqual(Array(6).fill(403));
    });
    for (const action of ["use_account", "manage_sources"])
      await as(someone("hr_link.lookup", `hr_link.${action}`), async () =>
        expect((await ask()).body.source.password).toBe("hr-pass-1"),
      );
    const scoped = {
      ...someone("hr_link.lookup", "hr_link.use_account"),
      permissionScopes: { "hr_link.use_account": [2] },
    };
    await as(scoped, async () =>
      expect((await ask()).body.source).toEqual({
        url: "http://hr.example.com",
      }),
    );
    // The older permissions open nothing here any more.
    await as(someone("hr_sync.edit", "settings.edit"), async () =>
      expect((await ask()).status).toBe(403),
    );
  });

  it("gives the new permissions once, to who used the link, where they did", async () => {
    const { MIGRATIONS } =
      await import("../../lib/migrations/public-migrations.js");
    const { q: sql } = MIGRATIONS.find(
      (m) => m.name === "users.grant_hr_link_permissions",
    )!;
    await q(`CREATE TABLE IF NOT EXISTS public.data_migrations_applied
               (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW());
             CREATE TABLE IF NOT EXISTS public.role_templates
               (id SERIAL PRIMARY KEY, key TEXT, name_ar TEXT, name_en TEXT,
                permissions TEXT[] NOT NULL DEFAULT '{}');`);
    const buttons = ["lookup", "use_account", "import", "manage_sources"].map(
      (a) => `hr_link.${a}`,
    );
    const users: Record<string, [string[], string[], string[], object]> = {
      none: [[], ["profiles.create", "settings.edit"], [], {}],
      viewer: [[], ["hr_sync.view"], [], {}],
      full: [[], ["hr_sync:view", "settings:edit"], [], {}],
      denied: [[], ["hr_sync.view", "hr_sync.edit"], ["hr_sync.edit"], {}],
      scoped: [
        [],
        ["hr_sync.view", "hr_sync.edit"],
        [],
        { "hr_sync.view": [1, 2], "hr_sync.edit": [2, 3] },
      ],
      boss: [["admin"], [], ["hr_sync.view"], {}],
    };
    for (const [name, [roles, has, denied, scopes]] of Object.entries(users))
      await q(
        `INSERT INTO public.users (username, password_hash, roles, permissions,
                                   denied_permissions, permission_scopes)
         VALUES ($1, 'x', $2, $3, $4, $5)`,
        [name, roles, has, denied, JSON.stringify(scopes)],
      );
    await q(sql);
    await q(sql);
    const now = async (name: string) =>
      (await q("SELECT * FROM public.users WHERE username = $1", [name]))[0];
    const got = async (name: string) =>
      (await now(name)).permissions.filter((p: string) =>
        p.startsWith("hr_link"),
      );
    expect(await got("none")).toEqual([]);
    expect(await got("viewer")).toEqual(["hr_link.view"]);
    expect(await got("full")).toEqual(["hr_link.view", ...buttons]);
    expect(await got("denied")).toEqual(["hr_link.view"]);
    expect((await now("scoped")).permission_scopes).toMatchObject({
      "hr_link.view": [1, 2],
      "hr_link.import": [2],
    });
    // An admin has every module, so what was taken away stays away.
    expect((await now("boss")).denied_permissions).toEqual([
      "hr_sync.view",
      "hr_link.view",
      ...buttons,
    ]);
  });

  it("hands a request out once, to its own hotel's bridge", async () => {
    const other = await newKey(2);
    const one = {
      propertyId: 1,
      kind: "ONE",
      employeeCode: "129",
      sourceId,
    };
    const { id } = (await call("POST", "/read", one)).body;
    expect(
      (await bridge("GET", "/next", undefined, other)).body.request,
    ).toBeNull();
    expect((await bridge("GET", "/next")).body.request).toEqual({
      id,
      propertyId: 1,
      kind: "ONE",
      employeeCode: "129",
      source: {
        url: "http://hr.example.com",
        username: "reader",
        password: "hr-pass-1",
        branch: "8",
      },
    });
    expect((await bridge("GET", "/next")).body.request).toBeNull();
    const result = { requestId: id, errorCode: "HR_LOGIN_FAILED" };
    expect((await bridge("POST", "/result", result, other)).status).toBe(409);
    expect((await bridge("POST", "/result", result)).status).toBe(200);
    expect((await bridge("POST", "/result", result)).status).toBe(409);
    expect(await review(id)).toEqual({
      status: "FAILED",
      errorCode: "HR_LOGIN_FAILED",
      branches: [],
    });
  });

  it("names the fields it does not accept, to the bridge and on the screen", async () => {
    await bridge("GET", "/next");
    const { id } = (
      await call("POST", "/read", { propertyId: 1, kind: "ALL", sourceId })
    ).body;
    await bridge("GET", "/next");
    const refused = ["employees.Address"];
    const sent = await bridge("POST", "/result", {
      requestId: id,
      employees: [person("301", { Address: { street: "private" } })],
    });
    expect(sent.status).toBe(400);
    expect(sent.body.refused).toEqual(refused);
    expect(JSON.stringify(sent.body)).not.toContain("private");
    expect(await review(id)).toEqual({
      status: "FAILED",
      errorCode: "HR_REFUSED",
      branches: [],
      refused,
    });
  });

  it("adds new employees, asking for a gender HR does not give", async () => {
    const id = await read([
      person("201"),
      person("202", {
        Gender: "Female",
        IdNumber: "29001011234527",
        Mobile: "01000000000",
        SectionName: "Pastry",
        ContractType: "Yearly",
        ContractDate: "2026-01-01",
        MaritalStatus: "Married",
      }),
      person("203", { Active: 0 }),
    ]);
    expect(
      JSON.stringify(await q("SELECT employees FROM hr_link_requests")),
    ).not.toContain("secret");
    const r = await review(id);
    expect(r.counts).toMatchObject({ new: 2, inactive: 1 });
    expect(r.newWithoutGender).toBe(1);
    expect(r.locations).toEqual(["White Hills"]);
    expect((await review(id, "&show=new&limit=1&page=2")).data).toHaveLength(1);

    expect(await apply(id)).toMatchObject({
      added: ["202"],
      needGender: ["201"],
      failed: [],
    });
    expect(await saved("202")).toMatchObject({
      first_name: "Samir",
      first_name_ar: "سمير",
      gender: "F",
      national_id: "29001011234527",
      date_of_birth: "1990-01-01",
      phone: "01000000000",
      status: "UNASSIGNED",
      hire_date: "2014-01-01",
      company_name: "White Hills",
      level: "4",
      section: "Pastry",
      contract_type: "Yearly",
      contract_start_date: "2026-01-01",
      marital_status: "MARRIED",
    });
    // Again, now with the answer: only the one left out is added.
    expect(await apply(id, { genders: { "201": "M" } })).toMatchObject({
      added: ["201"],
      updated: [],
    });
    expect(await saved("203")).toBeUndefined();
    expect(
      await q(
        "SELECT value FROM taal_housing.lookup_values WHERE category = 'department' AND value = 'Kitchen'",
      ),
    ).toHaveLength(1);
  });

  it("updates what changed and leaves housing's own data alone", async () => {
    await q(
      `UPDATE taal_housing.profiles
          SET status = 'ACTIVE', national_id = '29001011234567', phone = '010'
        WHERE profile_id = '202'`,
    );
    const id = await read([
      person("202", { DepartmentName: "Front Office", Active: false }),
    ]);
    expect((await review(id)).data[0]).toMatchObject({
      kind: "update",
      active: false,
      changes: [{ field: "department", from: "Kitchen", to: "Front Office" }],
    });
    expect((await apply(id)).updated).toEqual(["202"]);
    expect(await saved("202")).toMatchObject({
      department: "Front Office",
      status: "ACTIVE",
      gender: "F",
      national_id: "29001011234567",
      phone: "010",
    });
    expect((await saved("202")).department_ar).not.toBe("");
  });

  it("replaces typed personal data only when told to, and hides it from those who may not see it", async () => {
    const id = await read([
      person("202", {
        DepartmentName: "Front Office",
        Mobile: "01222222222",
        Address: "Street 1",
      }),
      // The same person under a new number.
      person("950", { IdNumber: "29001011234567", Gender: "Male" }),
    ]);
    const [row, twin] = (await review(id)).data;
    expect(row.changes).toEqual([
      { field: "phone", from: "010", to: "01222222222", typed: true },
      { field: "address", from: "", to: "Street 1" },
    ]);
    expect(twin.kind).toBe("duplicate");
    user = someone("hr_link.view");
    const masked = JSON.stringify(await review(id));
    user = root;
    expect(masked).toContain('"code":"202"');
    for (const text of ["01222222222", "Street 1", "29001011234567"])
      expect(masked).not.toContain(text);

    const first = await apply(id);
    expect(first).toMatchObject({ updated: ["202"], duplicates: ["950"] });
    expect(await saved("950")).toBeUndefined();
    expect(await saved("202")).toMatchObject({
      phone: "010",
      address: "Street 1",
    });
    expect((await review(id)).data[0].kind).toBe("differs");
    expect((await apply(id, { takeHrCodes: ["202"] })).updated).toEqual([
      "202",
    ]);
    expect((await saved("202")).phone).toBe("01222222222");
  });

  it("does not touch another person with the same number unless told to", async () => {
    const id = await read([
      person("201", { Name: "Hany Adel Saad", Arabic_Name: "هاني عادل سعد" }),
    ]);
    expect((await review(id)).data[0].kind).toBe("check");
    expect(await apply(id)).toMatchObject({ updated: [], needCheck: ["201"] });
    expect((await saved("201")).first_name).toBe("Samir");
    expect((await apply(id, { confirmedCodes: ["201"] })).updated).toEqual([
      "201",
    ]);
    expect((await saved("201")).first_name).toBe("Hany");
  });

  it("saves only the chosen employees, once each", async () => {
    const id = await read([person("301"), person("301"), person("302")]);
    const choice = { codes: ["301"], defaultGender: "M" };
    const both = await Promise.all([apply(id, choice), apply(id, choice)]);
    expect(both.flatMap((r) => r.added)).toEqual(["301"]);
    expect(await saved("302")).toBeUndefined();
  });

  it("stops the bridge and clears its answers when the link is removed", async () => {
    await call("DELETE", "/key?propertyId=1");
    expect((await bridge("GET", "/next")).status).toBe(401);
    expect(
      await q("SELECT 1 FROM hr_link_requests WHERE property_id = 1"),
    ).toEqual([]);
  });
});
