/**
 * The on-site HR Link bridge (interfaces/hr-link-bridge) against a small fake
 * of the HR web system: sign-in form, page token, session cookie, and an
 * employees list that ignores the number unless isQuickSearch is sent.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

const { HrClient, findLoginForm, runOnce } = createRequire(import.meta.url)(
  "../../../../../interfaces/hr-link-bridge/hr-link-bridge.cjs",
);

const listen = async (server: Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

let hr: Server;
let hrUrl: string;
let staff: any[];
let logins: URLSearchParams[];
let sessions: Set<string>;
/** Rows HR leaves out although it counts them in Total. */
let missing: number;

const employee = (n: number) => ({
  EmployeeCode: String(n),
  Name: `Employee ${n}`,
  Arabic_Name: `موظف ${n}`,
  DepartmentName: "Kitchen",
  HiringDate: "/Date(1388527200000)/",
  Active: true,
  IdNumber: null,
  Secret: "secret",
  Internal: "x",
});

beforeEach(async () => {
  staff = Array.from({ length: 205 }, (_, i) => employee(50001 + i));
  logins = [];
  sessions = new Set();
  missing = 0;
  hr = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    const url = new URL(req.url!, "http://hr");
    const sid = /sid=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    const html = (body: string, status = 200) =>
      res.writeHead(status, { "content-type": "text/html" }).end(body);

    if (url.pathname === "/Account/Login" && req.method === "GET")
      return html(`<form action="/Search"><input name="q"></form>
        <form action="/Account/Login?ReturnUrl=%2F&amp;x=1" method="post">
          <input name="__RequestVerificationToken" type="hidden" value="login&amp;1" />
          <input type="text" name="UserName" placeholder="a > b">
          <input type="password" name="Password"/>
          <input type="checkbox" name="RememberMe" value="true">
          <input type="hidden" name="RememberMe" value="false">
          <select name="LocationCode"><option value="1">A</option>
            <option value="2" selected>B</option></select>
        </form>`);
    if (url.pathname === "/Account/Login") {
      logins.push(form);
      if (form.get("Password") !== "right" || url.searchParams.get("x") !== "1")
        return html(
          `<form><input name="UserName"><input type="password" name="Password"></form>`,
        );
      const id = `s${logins.length}`;
      sessions.add(id);
      return res
        .writeHead(302, { location: "/", "set-cookie": `sid=${id}; path=/` })
        .end();
    }
    if (!sessions.has(sid))
      return res.writeHead(302, { location: "/Account/Login" }).end();
    if (url.pathname === "/Personal/Employee/Index")
      return html(
        `<input name="__RequestVerificationToken" type="hidden" value="page-token">`,
      );
    if (url.pathname === "/Personal/Employee/Employee_Read") {
      if (form.get("__RequestVerificationToken") !== "page-token")
        return html("Bad request", 400);
      const found =
        form.get("isQuickSearch") === "true"
          ? staff.filter((e) =>
              e.EmployeeCode.startsWith(form.get("srchQuickSearch")!),
            )
          : staff;
      const size = Number(form.get("pageSize"));
      const from = (Number(form.get("page")) - 1) * size;
      return res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          Data: found.slice(0, found.length - missing).slice(from, from + size),
          Total: found.length,
        }),
      );
    }
    return html("home");
  });
  hrUrl = await listen(hr);
});
afterEach(() => {
  hr.close();
});

const client = (over: object = {}) =>
  new HrClient({ url: hrUrl, username: "reader", password: "right", ...over });

describe("reading from HR", () => {
  it("signs in with the page's own form and reads one employee", async () => {
    const found = await client().employees("50007");
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual({
      EmployeeCode: "50007",
      Name: "Employee 50007",
      Arabic_Name: "موظف 50007",
      DepartmentName: "Kitchen",
      HiringDate: "/Date(1388527200000)/",
      Active: true,
    });
    expect(Object.fromEntries(logins[0]!)).toEqual({
      __RequestVerificationToken: "login&1",
      UserName: "reader",
      Password: "right",
      RememberMe: "false",
      LocationCode: "2",
    });
  });

  it("finds nobody for a number HR does not have, or only starts with", async () => {
    expect(await client().employees("99999")).toEqual([]);
    expect(await client().employees("5000")).toEqual([]);
  });

  it("reads every page", async () => {
    const all = await client().employees();
    expect(all).toHaveLength(205);
    expect(new Set(all.map((e: any) => e.EmployeeCode)).size).toBe(205);
  });

  it("refuses to pass part of the list off as all of it", async () => {
    missing = 3;
    await expect(client().employees()).rejects.toMatchObject({
      code: "HR_INCOMPLETE",
    });
  });

  it("signs in again when the session has ended", async () => {
    const c = client();
    await c.employees("50007");
    sessions.clear();
    expect(await c.employees("50008")).toHaveLength(1);
    expect(logins).toHaveLength(2);
  });

  it("sends a wrong password once only", async () => {
    const c = client({ password: "wrong" });
    for (let i = 0; i < 3; i++)
      await expect(c.employees("50007")).rejects.toMatchObject({
        code: "HR_LOGIN_FAILED",
      });
    expect(logins).toHaveLength(1);
  });

  it("does not follow HR to another site", async () => {
    const elsewhere = createServer((_req, res) => {
      res.writeHead(302, { location: "http://example.invalid/login" }).end();
    });
    const url = await listen(elsewhere);
    await expect(client({ url }).employees("1")).rejects.toMatchObject({
      code: "HR_UNEXPECTED",
    });
    elsewhere.close();
  });

  it("reports a site that does not answer", async () => {
    await expect(
      client({ url: "http://127.0.0.1:1" }).employees("1"),
    ).rejects.toMatchObject({ code: "HR_UNREACHABLE" });
  });

  it("does not take a page without a password box for a sign-in form", () => {
    expect(findLoginForm(`<form><input name="q"></form>`)).toBeNull();
  });
});

describe("answering Housing", () => {
  it("passes the answer on with its key, and an error as a code", async () => {
    const waiting = [
      { id: 1, propertyId: 5, kind: "ONE", employeeCode: "50007" },
      { id: 2, propertyId: 5, kind: "ALL", employeeCode: null },
    ];
    const answers: any[] = [];
    const housing = createServer(async (req, res) => {
      expect(req.headers["x-hr-link-key"]).toBe("k");
      let raw = "";
      for await (const chunk of req) raw += chunk;
      if (raw) answers.push(JSON.parse(raw));
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify({ request: raw ? null : (waiting.shift() ?? null) }),
        );
    });
    const to = { url: await listen(housing), key: "k" };
    const c = client();
    expect(await runOnce(to, c)).toBe(true);
    missing = 1;
    expect(await runOnce(to, c)).toBe(true);
    expect(await runOnce(to, c)).toBe(false);
    housing.close();

    expect(answers[0]).toMatchObject({ requestId: 1, propertyId: 5 });
    expect(answers[0].employees[0].EmployeeCode).toBe("50007");
    expect(answers[1]).toEqual({
      requestId: 2,
      propertyId: 5,
      errorCode: "HR_INCOMPLETE",
    });
    expect(JSON.stringify(answers)).not.toContain("secret");
  });
});
