/**
 * The on-site HR Link bridge (interfaces/hr-link-bridge) against a small fake
 * of the HR web system: sign-in with a branch, page token, session cookie, an
 * employees list that ignores the number unless isQuickSearch is sent, and
 * the extra reads (directory, details, profile page, photo).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const {
  HrClient,
  describe: describeEmployee,
  fieldNames,
  housingConfigs,
  loadConfigs,
  runOnce,
} = createRequire(import.meta.url)(
  "../../../../../interfaces/hr-link-bridge/hr-link-bridge.cjs",
);

const listen = async (server: Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const PNG = Buffer.from("89504e470d0a1a0a00", "hex");
const BRANCHES = `<select id="SelectedBranchId" name="SelectedBranchId">
  <option value="">اختر الفرع</option><option value="7">الفندق الأول &amp; النادي</option>
  <option value="8"> Second  Hotel </option></select>`;

let hr: Server;
let hrUrl: string;
let staff: any[];
let logins: any[];
let hits: Record<string, number>;
let sessions: Set<string>;
/** Rows HR leaves out although it counts them in Total. */
let missing: number;
/** The list of branches on the sign-in page. */
let branches: string;
/** What the sign-in answers instead of a success. */
let loginAnswer: object | null;
/** The directory's rows, from the usual ones. */
let directory: (rows: any[]) => any[];
/** The page to ask HR for a change of data. */
let requestPage: string;
/** What the contracts tab answers. */
let contracts: object;
const contractRows = (...ends: unknown[]) => ({
  Data: ends.map((ContractExpireDate) => ({ ContractExpireDate })),
});
/** The profile page, for an employee. */
let profilePage: (e: any) => string | null;

const employee = (n: number) => ({
  EmployeeCode: String(n),
  Name: `Employee ${n}`,
  Arabic_Name: `موظف ${n}`,
  DepartmentName: "Kitchen",
  SectionName: "Pastry",
  HiringDate: "/Date(1388527200000)/",
  Active: true,
  IdNumber: null,
  Secret: "secret",
  Internal: "x",
});
const usualPage = (e: any) => `<html><head><title>Id Number</title></head>
  <h3>${e.Name}</h3><script>var x = "<b>Id Number</b><i>1</i>"</script>
  <select><option>Someone Else</option></select>
  <div><label>Id Number<span>*</span></label><span>: </span><p>29001011234567</p></div>
  <div><label>Birth Date</label><input type="text" value="1990/01/01"></div>
  <table><tr><td>Nationality</td><td>Egyptian</td></tr>
  <tr><td>Gender</td><td>Female</td></tr><tr><td>Religion</td><td></td></tr></table>`;

beforeEach(async () => {
  staff = Array.from({ length: 205 }, (_, i) => employee(50001 + i));
  logins = [];
  hits = {};
  sessions = new Set();
  missing = 0;
  branches = BRANCHES;
  loginAnswer = null;
  profilePage = usualPage;
  directory = (rows) => rows;
  requestPage = `<select id="MaritalCode"><option value="1">Single</option>
    <option value="2">Married</option></select>`;
  contracts = contractRows(
    "/Date(1577829600000)/",
    "/Date(1893448800000)/",
    null,
  );
  hr = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url!, "http://hr");
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1;
    const sid = /sid=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    const html = (body: string, status = 200) =>
      res.writeHead(status, { "content-type": "text/html" }).end(body);
    const json = (body: unknown) =>
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    const loginPage = `<input name="__RequestVerificationToken" type="hidden" value="login&amp;1" />
      ${branches}<input type="text" name="UserName" placeholder="a > b">
      <input type="password" name="Password"/>`;

    if (url.pathname === "/Login" && req.method === "GET")
      return html(loginPage);
    if (url.pathname === "/Login") {
      const body = JSON.parse(raw);
      logins.push(body);
      if (req.headers["requestverificationtoken"] !== "login&1")
        return html("Bad request", 400);
      if (loginAnswer) return json(loginAnswer);
      if (body.Password !== "right")
        return json({ Success: false, Message: "Wrong password" });
      const id = `s${logins.length}`;
      sessions.add(id);
      res.setHeader("set-cookie", `sid=${id}; path=/`);
      return json({ Success: true, Url: "/", IsFirstLogin: false });
    }
    if (!sessions.has(sid))
      return res.writeHead(302, { location: "/Login" }).end();
    const one = (param: string) =>
      staff.find((e) => e.EmployeeCode === url.searchParams.get(param));

    if (url.pathname === "/Personal/Employee/Index")
      return html(
        `<input name="__RequestVerificationToken" type="hidden" value="page-token">`,
      );
    if (url.pathname === "/MyEmployee/MyProfile") {
      const page = profilePage(one("empCode"));
      return page === null ? html("Not allowed", 500) : html(page);
    }
    if (url.pathname.endsWith("/GetEmployeeInfo"))
      return json({
        BirthDate: "/Date(631144800000)/",
        ArabicFullAddress: "شارع البحر",
        EngFullAddress: "",
        Mobile: "",
        MaritalCode: 2,
        Salary: "secret",
      });
    if (url.pathname === "/WorkFlow/ChangeEmployeeDataRequest")
      return html(requestPage);
    if (url.pathname === "/Personal/Employee/Details") {
      const e = one("id");
      return html(`<h4>${e.Name}</h4><img src="/logo.png">
        <img src="/_DC/1/EmployeesImage/${e.EmployeeCode}/0.png">
        <dt>EMail</dt><dd>card@example.com</dd>`);
    }
    if (url.pathname.startsWith("/_DC/"))
      return res.writeHead(200, { "content-type": "image/png" }).end(PNG);

    const form = new URLSearchParams(raw);
    if (form.get("__RequestVerificationToken") !== "page-token")
      return html("Bad request", 400);
    if (url.pathname === "/Common/GetEmployeesByUserPrivilege")
      return json(
        directory(
          staff.map((e) => ({
            Value: e.EmployeeCode,
            Name: e.Name,
            Mobile: "01000000000",
            Email: e.EmployeeCode === "50007" ? "a@example.com" : "",
            ContractExpireDate: "/Date(1893448800000)/",
            Sex: true,
            ImagePath: `http://localhost:80/_DC/1/EmployeesImage/${e.EmployeeCode}/0.png`,
            Salary: "secret",
          })),
        ),
      );
    if (url.pathname === "/MyEmployee/EmployeesSubContractsView_Read")
      return json(contracts);
    if (url.pathname === "/Personal/Employee/Employee_Read") {
      const found =
        form.get("isQuickSearch") === "true"
          ? staff.filter((e) =>
              e.EmployeeCode.startsWith(form.get("srchQuickSearch")!),
            )
          : staff;
      const size = Number(form.get("pageSize"));
      const from = (Number(form.get("page")) - 1) * size;
      return json({
        Data: found.slice(0, found.length - missing).slice(from, from + size),
        Total: found.length,
      });
    }
    return html("home");
  });
  hrUrl = await listen(hr);
});
afterEach(() => {
  hr.close();
});

const account = (over: object = {}) => ({
  url: hrUrl,
  branch: "7",
  username: "reader",
  password: "right",
  ...over,
});
const client = (over: object = {}) => new HrClient(account(over));

describe("reading from HR", () => {
  it("signs in and reads everything about one employee", async () => {
    const found = await client().employees("50007");
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual({
      EmployeeCode: "50007",
      Name: "Employee 50007",
      Arabic_Name: "موظف 50007",
      DepartmentName: "Kitchen",
      SectionName: "Pastry",
      HiringDate: "/Date(1388527200000)/",
      Active: true,
      ContractExpireDate: "2030-01-01",
      MaritalStatus: "Married",
      BirthDate: "/Date(631144800000)/",
      IdNumber: "29001011234567",
      Nationality: "Egyptian",
      Gender: "Female",
      Mobile: "01000000000",
      Email: "a@example.com",
      Address: "شارع البحر",
      Photo: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    expect(logins).toEqual([
      {
        SelectedBranchId: 7,
        UserName: "reader",
        Password: "right",
        RedirectURL: "",
        __RequestVerificationToken: "login&1",
      },
    ]);
  });

  it("finds nobody for a number HR does not have, or only starts with", async () => {
    expect(await client().employees("99999")).toEqual([]);
    expect(await client().employees("5000")).toEqual([]);
  });

  it("reads every page, and no photos, for everyone", async () => {
    const all = await client().employees();
    expect(all).toHaveLength(205);
    expect(new Set(all.map((e: any) => e.EmployeeCode)).size).toBe(205);
    expect(all.filter((e: any) => e.IdNumber && !e.Photo)).toHaveLength(205);
    expect(hits["/Common/GetEmployeesByUserPrivilege"]).toBe(1);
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

  it("starts over when the session ends halfway through the details", async () => {
    let served = 0;
    profilePage = (e) => {
      if (++served === 50) sessions.clear();
      return usualPage(e);
    };
    const all = await client().employees();
    expect(all.filter((e: any) => e.Incomplete)).toHaveLength(0);
    expect(logins).toHaveLength(2);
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

  it("shows what was read in a test without showing the data", async () => {
    const c = client();
    const text = describeEmployee((await c.employees("50007"))[0], c) as string;
    expect(text).toContain("14 digits");
    for (const private_ of ["29001011234567", "01000000000", "a@example.com"])
      expect(text).not.toContain(private_);
  });
});

it("lists the names of what HR has, and no values", async () => {
  const text = (await fieldNames(client(), "50007")) as string;
  for (const name of ["Internal", "IdNumber (empty)", "Salary", "Birth Date"])
    expect(text).toContain(name);
  for (const value of [
    "secret",
    "50007",
    "29001011234567",
    "1990/01/01",
    "01000000000",
    "شارع",
  ])
    expect(text).not.toContain(value);
});

describe("the directory", () => {
  it("finds someone whose number is padded and name is written with it", async () => {
    directory = (rows) =>
      rows.map(({ Value, Name, ...row }) => ({
        Id: `00${Value}`,
        Text: `${Value} - ${Name}`,
        ...row,
      }));
    const c = client();
    expect((await c.employees("50007"))[0].Email).toBe("a@example.com");
    expect(c.problems.size).toBe(0);
  });

  it("says so when someone is missing, and asks HR's other pages", async () => {
    directory = (rows) => [{ ...rows[1], DepartmentCode: "50007" }];
    const c = client();
    const [e] = await c.employees("50007");
    expect(e).toMatchObject({
      Incomplete: true,
      Email: "card@example.com",
      ContractExpireDate: "2030-01-01",
    });
    expect(e.Photo).toBeTruthy();
    const text = describeEmployee(e, c) as string;
    expect(text).toContain("1 rows, 1 with the number, 0 with the name");
    expect(text).toContain("DepartmentCode");
    expect(text).not.toContain("Employee 50002");
  });

  it("tells an empty value from one that was not read", async () => {
    directory = (rows) =>
      rows.map((row) => ({ ...row, ImagePath: "/images/nobody.png" }));
    const c = client();
    const [e] = await c.employees("50007");
    expect(e.Photo).toBeUndefined();
    expect(e.Incomplete).toBeUndefined();
    const text = describeEmployee(e, c) as string;
    expect(text).toContain("shared picture");
    expect(text).toContain("empty in HR");
  });
});

describe("the contract end", () => {
  const read = async (inDirectory: unknown, tab: object) => {
    directory = (rows) =>
      rows.map((row) => ({ ...row, ContractExpireDate: inDirectory }));
    contracts = tab;
    const c = client();
    const [e] = await c.employees("50007");
    return [e.ContractExpireDate, describeEmployee(e, c) as string];
  };

  it("is read in every way HR writes a date", async () => {
    for (const end of ["2030/1/5", "05/01/2030", "2030-01-05T00:00:00"])
      expect((await read(end, contractRows()))[0]).toBe("2030-01-05");
  });

  it("is the latest one when a renewal is only in the contracts tab", async () => {
    const old = "2020/01/05";
    expect((await read(old, contractRows(old, "2030/1/5")))[0]).toBe(
      "2030-01-05",
    );
    const [end, text] = await read(old, contractRows());
    expect(end).toBe("2020-01-05");
    expect(text).toContain("it has passed");
  });
});

describe("the contract's start and type", () => {
  const contract = (start: string, end: string | null, type = "") => ({
    ContractDate: start,
    ContractExpireDate: end,
    Contract_NameEN: type,
    Contract_NameAR: "عقد",
    Amount: 987654,
  });
  const read = async (inDirectory: object, ...rows: object[]) => {
    directory = (all) => all.map((row) => ({ ...row, ...inDirectory }));
    contracts = { Data: rows };
    return (await client().employees("50007"))[0];
  };

  it("belong to the newest contract", async () => {
    const old = contract("2024/1/1", "2024/12/31", "Seasonal");
    expect(
      await read(old, contract("2026/1/1", "2030/1/1", "Yearly"), old),
    ).toMatchObject({
      ContractDate: "2026-01-01",
      ContractExpireDate: "2030-01-01",
      ContractType: "Yearly",
    });
    // The newest one is open: the end of an older one is not its end.
    const open = await read(old, old, contract("2025/1/1", null));
    expect(open).toMatchObject({
      ContractDate: "2025-01-01",
      ContractType: "عقد",
    });
    expect(open.ContractExpireDate).toBeUndefined();
  });

  it("come from the directory when the contracts tab has nothing", async () => {
    expect(
      await read({
        ContractDate: "2026/1/1",
        ContractExpireDate: "2030/1/1",
      }),
    ).toMatchObject({
      ContractDate: "2026-01-01",
      ContractExpireDate: "2030-01-01",
    });
  });

  it("never bring the amount along", async () => {
    const e = await read({}, contract("2026/1/1", "2030/1/1", "Yearly"));
    expect(JSON.stringify(e)).not.toContain("987654");
  });
});

describe("the marital status", () => {
  const read = async () => {
    const c = client();
    const [e] = await c.employees("50007");
    return [e.MaritalStatus, describeEmployee(e, c) as string];
  };

  it("is taken in words from the profile page first", async () => {
    profilePage = (e) =>
      `${usualPage(e)}<label>Marital Status</label><b>Divorced</b>`;
    expect((await read())[0]).toBe("Divorced");
    expect(hits["/WorkFlow/ChangeEmployeeDataRequest"]).toBeUndefined();
  });

  it("is looked up in a list that a script fills", async () => {
    requestPage = `<script>$("#x").kendoDropDownList({"dataSource":[
      {"Text":"Night","Value":"2"},{"Text":"\\u0645\\u062a\\u0632\\u0648\\u062c","Value":"2"}]})</script>`;
    expect((await read())[0]).toBe("متزوج");
  });

  it("is left out, and said so, when its number has no known meaning", async () => {
    requestPage = "<select id='Shift'><option value=2>Night</option></select>";
    const [status, text] = await read();
    expect(status).toBeUndefined();
    expect(text).toContain("Could not read the marital status");
  });
});

describe("the profile page", () => {
  const read = async () => {
    const c = client();
    return { e: (await c.employees("50007"))[0], problems: c.problems };
  };

  it("never takes the national ID from a page about somebody else", async () => {
    // Their name is only in the list of people to choose from.
    profilePage = () =>
      usualPage(employee(50100)).replace(
        "Someone Else",
        "Employee 50007 (50007)",
      );
    const { e, problems } = await read();
    expect(e.IdNumber).toBeUndefined();
    expect(e.Gender).toBeUndefined();
    expect(e.Incomplete).toBe(true);
    expect(e.Mobile).toBe("01000000000");
    expect(problems.get("profile page")).toContain("name");
  });

  it("nor when the birth date is another than HR's own data says", async () => {
    profilePage = (e) => usualPage(e).replace("1990/01/01", "1985/05/05");
    expect((await read()).e.IdNumber).toBeUndefined();
  });

  it("does not take the next label for a missing value", async () => {
    profilePage = (e) => usualPage(e).replace("29001011234567", "");
    const { e, problems } = await read();
    expect(e.IdNumber).toBeUndefined();
    expect(e.Nationality).toBe("Egyptian");
    expect(problems.has("national ID")).toBe(true);
  });

  it("stops asking when the account may not open it", async () => {
    profilePage = () => null;
    const all = await client().employees();
    expect(all).toHaveLength(205);
    expect(all.every((e: any) => e.Incomplete && e.Address)).toBe(true);
    expect(hits["/MyEmployee/MyProfile"]).toBeLessThan(10);
  });
});

describe("signing in", () => {
  it("picks the branch by name or by number", async () => {
    for (const [branch, value] of [
      ["الفندق الاول & النادى", 7],
      ["second hotel", 8],
      [8, 8],
    ]) {
      logins = [];
      expect(await client({ branch }).employees("50007")).toHaveLength(1);
      expect(logins[0].SelectedBranchId).toBe(value);
    }
  });

  it("names the branches, and sends no password, when it is missing or wrong", async () => {
    for (const branch of [undefined, "", "Third"])
      await expect(client({ branch }).employees("50007")).rejects.toMatchObject(
        {
          code: "HR_BRANCH",
          branches: [
            { name: "الفندق الأول & النادي", number: "7" },
            { name: "Second Hotel", number: "8" },
          ],
        },
      );
    expect(logins).toHaveLength(0);
  });

  it("asks for the number when two branches share a name", async () => {
    branches = BRANCHES.replace(" Second  Hotel ", "الفندق الأول &amp; النادي");
    await expect(
      client({ branch: "الفندق الأول & النادي" }).employees("50007"),
    ).rejects.toMatchObject({ code: "HR_BRANCH" });
    expect(logins).toHaveLength(0);
  });

  it("needs the number when a script brings the list", async () => {
    branches = `<select name="SelectedBranchId"><option value="">اختر الفرع</option></select>`;
    await expect(
      client({ branch: "Second Hotel" }).employees("50007"),
    ).rejects.toMatchObject({ code: "HR_BRANCH" });
    expect(logins).toHaveLength(0);
    expect(await client({ branch: "8" }).employees("50007")).toHaveLength(1);
  });

  it("sends a wrong password once only", async () => {
    const c = client({ password: "wrong" });
    for (let i = 0; i < 3; i++)
      await expect(c.employees("50007")).rejects.toMatchObject({
        code: "HR_LOGIN_FAILED",
      });
    expect(logins).toHaveLength(1);
  });

  it("stops at an account that must change its password, without its link", async () => {
    loginAnswer = {
      Success: true,
      IsFirstLogin: true,
      Url: "/login/change?password=right",
    };
    const err = await client()
      .employees("50007")
      .catch((e: any) => e);
    expect(err.code).toBe("HR_LOGIN_FAILED");
    expect(err.message).not.toContain("right");
    expect(hits["/login/change"]).toBeUndefined();
  });
});

describe("answering Housing", () => {
  it("uses the account it is given, and passes answers and errors on", async () => {
    const waiting: object[] = [
      { id: 1, kind: "TEST", source: account() },
      { id: 2, kind: "ONE", employeeCode: "50007", source: account() },
      { id: 3, kind: "TEST", source: account({ branch: "x" }) },
      { id: 4, kind: "ALL", source: account({ password: "wrong" }) },
      { id: 5, kind: "ALL", source: account({ password: "wrong" }) },
    ].map((r) => ({ propertyId: 5, ...r }));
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
    for (let i = 0; i < 5; i++) expect(await runOnce(to)).toBe(true);
    expect(await runOnce(to)).toBe(false);
    housing.close();

    expect(answers[0]).toEqual({
      requestId: 1,
      propertyId: 5,
      test: { total: 205, locations: [] },
    });
    expect(answers[1].employees[0].EmployeeCode).toBe("50007");
    expect(answers[2].errorCode).toBe("HR_BRANCH");
    expect(answers[2].branches).toHaveLength(2);
    expect(answers[3].errorCode).toBe("HR_LOGIN_FAILED");
    expect(answers[4].errorCode).toBe("HR_LOGIN_FAILED");
    // The test and one read; the wrong password was not sent again.
    expect(logins.filter((l) => l.Password === "wrong")).toHaveLength(1);
    expect(JSON.stringify(answers)).not.toContain("secret");
  });

  it("reads one config file per hotel", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "hr-link-"));
    expect(() => loadConfigs(folder)).toThrow();
    for (const [name, text] of [
      ["hr-link-bridge.config.json", '\uFEFF{"housing":{"key":"a"}}'],
      ["hr-link-bridge.config.3.json", '{"housing":{"key":"b"}}'],
      ["other.json", "x"],
    ])
      writeFileSync(path.join(folder, name!), text!);
    expect(
      loadConfigs(folder)
        .map((c: any) => c.housing.key)
        .sort(),
    ).toEqual(["a", "b"]);
  });

  it("does not stop for a file left from --test", () => {
    const test = {
      file: "hr-link-bridge.config.json",
      housing: { url: "", key: "" },
      hr: { url: "http://hr.test" },
    };
    const real = {
      file: "hr-link-bridge.config.1.json",
      housing: { url: "https://housing.test", key: "k" },
    };
    expect(housingConfigs([test, real])).toEqual([real]);
    expect(() => housingConfigs([test])).toThrow(/test file.*Download/);
    // One that is half filled is a mistake to correct, not a test file.
    const half = { ...real, housing: { url: real.housing.url, key: "" } };
    expect(() => housingConfigs([half])).toThrow(/"housing.key" is empty/);
  });
});
