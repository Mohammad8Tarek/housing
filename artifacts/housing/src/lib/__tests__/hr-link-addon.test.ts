/**
 * The HR Link browser add-on in a real Chromium: a page of "Housing" asks, the
 * add-on signs in to a small fake of the HR site and reads an employee.
 * Needs Chromium (CHROMIUM, or /usr/bin/chromium as on GitHub's machines);
 * without one the test is skipped, but never in CI.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { addonFiles, wayToRead, zip } from "../hr-link-addon";

const CHROMIUM = [process.env["CHROMIUM"], "/usr/bin/chromium"].find(
  (file) => file && existsSync(file),
);

const PNG = Buffer.from("89504e470d0a1a0a00", "hex");
const TOKEN = (value: string) =>
  `<input name="__RequestVerificationToken" type="hidden" value="${value}">`;
const person = {
  EmployeeCode: "50007",
  Name: "Samir Nabil",
  Arabic_Name: "سمير نبيل",
  Active: 1,
};

it("makes a zip that names its files and their sums", () => {
  const file = Buffer.from(zip({ "a.txt": "hello", "b.txt": "أهلا" }));
  expect(file.readUInt32LE(0)).toBe(0x04034b50);
  expect(file.readUInt32LE(14)).toBe(crc32("hello"));
  expect(file.toString("utf8", 30, 40)).toBe("a.txthello");
  const end = file.length - 22;
  expect(file.readUInt32LE(end)).toBe(0x06054b50);
  expect(file.readUInt16LE(end + 10)).toBe(2);
  const list = file.readUInt32LE(end + 16);
  expect(file.readUInt32LE(list)).toBe(0x02014b50);
  expect(list + file.readUInt32LE(end + 12)).toBe(end);
  // The second file is where the list says it is.
  const second = list + 46 + "a.txt".length;
  expect(file.readUInt32LE(second)).toBe(0x02014b50);
  expect(file.readUInt32LE(file.readUInt32LE(second + 42))).toBe(0x04034b50);
});

it("hands the account to who may use it, and reads another way for the rest", () => {
  const address = "http://hr.example.com";
  const addon = { version: "1.1.0", sites: ["hr.example.com"] };
  const way = (mayUseAccount: boolean, online: boolean, has = addon) =>
    wayToRead(address, has, { mayUseAccount, online });
  expect(way(true, true)).toBe("ADDON");
  expect(way(false, true)).toBe("PROGRAM");
  expect(way(false, false)).toBe("OWN_SIGN_IN");
  // The first version would try to sign in with no account.
  const first = { ...addon, version: "1.0.0" };
  expect(way(false, false, first)).toBeNull();
  expect(way(true, false, first)).toBe("ADDON");
  expect(way(true, false, { ...addon, sites: [] })).toBeNull();
});

describe.skipIf(!CHROMIUM && !process.env["CI"])("HR Link add-on", () => {
  let hr: Server;
  let housing: Server;
  let hrUrl: string;
  let housingUrl: string;
  let browser: ChildProcess;
  let logins: any[] = [];
  /** Whom HR gave employees to. */
  let readers: string[] = [];
  let send: (method: string, params?: object, sessionId?: string) => any;

  const listen = async (server: Server, host: string) => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return `http://${host}:${(server.address() as AddressInfo).port}`;
  };
  /** Opens a page and returns a way to run code in it. */
  const open = async (url: string) => {
    const { targetId } = await send("Target.createTarget", { url });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    return async (expression: string) => {
      const { result, exceptionDetails } = await send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
      return result.value;
    };
  };
  const until = async (check: () => Promise<unknown>) => {
    for (let i = 0; i < 100; i++) {
      const value = await check().catch(() => null);
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("nothing came");
  };
  const ask = (page: (code: string) => Promise<any>, over: object = {}) => {
    const request = {
      id: 1,
      kind: "ONE",
      employeeCode: "50007",
      source: {
        url: hrUrl,
        username: "reader",
        password: "right",
        branch: "7",
      },
      ...over,
    };
    return page(`new Promise((done) => {
      const id = Math.random();
      addEventListener("message", ({ data }) => {
        if (data.from === "hr-link-addon" && data.id === id) done(data.answer);
      });
      postMessage({ to: "hr-link-addon", id, request: ${JSON.stringify(request)} });
    })`);
  };

  beforeAll(async () => {
    hr = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { pathname } = new URL(req.url!, "http://hr");
      const signedInAs = /sid=(\w+)/.exec(req.headers.cookie ?? "")?.[1];
      const html = (body: string) =>
        res.writeHead(200, { "content-type": "text/html" }).end(body);
      const json = (body: unknown) =>
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(body));
      // The person's own visit, and what HR takes them for.
      if (pathname === "/mine") {
        res.setHeader(
          "set-cookie",
          "sid=person; path=/; HttpOnly; SameSite=Lax",
        );
        return html("signed in");
      }
      if (pathname === "/who") return html(signedInAs ?? "nobody");
      if (pathname === "/Login" && req.method === "GET")
        return signedInAs
          ? res.writeHead(302, { location: "/home" }).end()
          : html(`${TOKEN("login")}<input type="password" name="Password">`);
      if (pathname === "/Login") {
        const body = JSON.parse(raw);
        logins.push(body);
        if (body.Password !== "right") return json({ Success: false });
        res.setHeader("set-cookie", "sid=reader; path=/; HttpOnly");
        return json({ Success: true });
      }
      if (pathname === "/leave") {
        res.setHeader("set-cookie", "sid=; path=/; Max-Age=0");
        return html("signed out");
      }
      if (!signedInAs) return res.writeHead(302, { location: "/Login" }).end();
      if (pathname === "/Personal/Employee/Index") return html(TOKEN("page"));
      if (pathname === "/Personal/Employee/Employee_Read") {
        readers.push(signedInAs);
        return json({ Data: [person], Total: 1 });
      }
      if (pathname === "/Common/GetEmployeesByUserPrivilege")
        return json([
          {
            ...person,
            Mobile: "01000000000",
            ImagePath: "/photos/50007/0.png",
          },
        ]);
      if (pathname.startsWith("/photos/"))
        return res.writeHead(200, { "content-type": "image/png" }).end(PNG);
      return res.writeHead(404).end();
    });
    housing = createServer((_req, res) =>
      res.writeHead(200, { "content-type": "text/html" }).end("<p>Housing</p>"),
    );
    // Two names for one computer, so the browser sees two sites.
    hrUrl = await listen(hr, "127.0.0.1");
    housingUrl = await listen(housing, "localhost");

    const folder = mkdtempSync(path.join(tmpdir(), "hr-link-addon-"));
    const addon = path.join(folder, "addon");
    mkdirSync(addon);
    for (const [name, text] of Object.entries(
      await addonFiles(housingUrl, ["127.0.0.1"]),
    ))
      writeFileSync(path.join(addon, name), text);
    browser = spawn(CHROMIUM ?? "chromium", [
      "--headless=new",
      "--no-sandbox",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(folder, "profile")}`,
      `--disable-extensions-except=${addon}`,
      `--load-extension=${addon}`,
      "about:blank",
    ]);
    const address = await new Promise<string>((resolve, reject) => {
      let said = "";
      browser.stderr!.on("data", (chunk) => {
        said += chunk;
        const found = /listening on (ws:\S+)/.exec(said);
        if (found) resolve(found[1]!);
      });
      browser.on("error", reject);
      browser.on("exit", () => reject(new Error(said)));
    });
    const socket = new WebSocket(address);
    await new Promise((r) => socket.addEventListener("open", r));
    let last = 0;
    const waiting = new Map<number, (message: any) => void>();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data));
      waiting.get(message.id)?.(message);
    });
    send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++last;
        waiting.set(id, ({ result, error }) =>
          error ? reject(new Error(error.message)) : resolve(result),
        );
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
  }, 60_000);

  afterAll(() => {
    browser?.kill();
    hr?.close();
    housing?.close();
  });

  it("reads an employee, and leaves the person signed in as they were", async () => {
    const own = await open(`${hrUrl}/mine`);
    const who = () => own(`fetch("/who").then((r) => r.text())`);
    await until(async () => (await who()) === "person");

    const page = await open(housingUrl);
    const hello = await until(() =>
      page(`new Promise((done) => {
        addEventListener("message", ({ data }) => data.from && done(data.hello));
        postMessage({ to: "hr-link-addon", hello: true });
        setTimeout(done, 500);
      })`),
    );
    expect(hello).toMatchObject({ sites: ["127.0.0.1"] });

    const answer = await ask(page);
    expect(answer.employees, JSON.stringify(answer)).toEqual([
      expect.objectContaining({
        EmployeeCode: "50007",
        Name: "Samir Nabil",
        Mobile: "01000000000",
        Photo: `data:image/png;base64,${PNG.toString("base64")}`,
      }),
    ]);
    expect(logins).toEqual([
      expect.objectContaining({ SelectedBranchId: 7, UserName: "reader" }),
    ]);
    expect(await who()).toBe("person");
    expect(readers).toEqual(["reader"]);

    // Two at once wait for each other, and a refusal arrives as one.
    logins = [];
    const [wrong, right] = await Promise.all([
      ask(page, {
        source: { url: hrUrl, username: "x", password: "wrong", branch: "7" },
      }),
      ask(page, { kind: "TEST" }),
    ]);
    expect(wrong).toEqual({ errorCode: "HR_LOGIN_FAILED" });
    expect(right).toEqual({ test: { total: 1, locations: [] } });
    expect(await who()).toBe("person");
    // Without an account it reads as the person, and types nothing for them.
    logins = [];
    readers = [];
    const withoutAccount = { source: { url: hrUrl } };
    expect((await ask(page, withoutAccount)).employees).toEqual([
      expect.objectContaining({ EmployeeCode: "50007" }),
    ]);
    expect(await who()).toBe("person");
    expect(readers).toEqual(["person"]);
    await own(`fetch("/leave").then((r) => r.text())`);
    expect(await ask(page, withoutAccount)).toEqual({
      errorCode: "HR_SIGN_IN_FIRST",
    });
    expect(logins).toEqual([]);
    // Not on its list: the account goes nowhere.
    logins = [];
    const elsewhere = hrUrl.replace("127.0.0.1", "localhost");
    expect(
      await ask(page, {
        source: { url: elsewhere, username: "x", password: "y", branch: "7" },
      }),
    ).toEqual({ errorCode: "HR_UNREACHABLE" });
    expect(logins).toEqual([]);
  }, 60_000);

  it("does not answer pages other than Housing", async () => {
    const other = await open(`${hrUrl}/who`);
    expect(
      await other(`new Promise((done) => {
        addEventListener("message", ({ data }) => data.from && done("answered"));
        postMessage({ to: "hr-link-addon", hello: true });
        setTimeout(() => done("quiet"), 1000);
      })`),
    ).toBe("quiet");
  }, 30_000);
});
