import { afterEach, describe, expect, it } from "vitest";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isInternalAddress, reachSignInPage } from "../hr-link/reach.js";

let site: Server | undefined;
const serve = async (answer: RequestListener) => {
  site = createServer(answer);
  await new Promise<void>((r) => site!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
};
afterEach(() => {
  site?.closeAllConnections();
  site?.close();
  site = undefined;
});
/** The test site is on this computer, which the real check refuses. */
const reach = async (address: string) =>
  (await reachSignInPage(address, () => false)).outcome;

describe("opening an HR site from the server", () => {
  it("knows the sign-in page, and sends nothing but a request for it", async () => {
    const asked: string[] = [];
    const url = await serve(async (req, res) => {
      let body = "";
      for await (const part of req) body += part;
      asked.push(`${req.method} ${req.url} ${body}`.trim());
      if (req.url === "/Login")
        return res.writeHead(302, { location: "/login?x=1" }).end();
      res.end(`<form><input name="Password" type="password"></form>`);
    });
    expect(await reach(url)).toBe("SIGN_IN_PAGE");
    expect(asked).toEqual(["GET /Login", "GET /login?x=1"]);
  });

  it("tells a refusal, another page and another site apart", async () => {
    let answer: RequestListener = (_req, res) => res.writeHead(403).end();
    const url = await serve((req, res) => answer(req, res));
    expect(await reachSignInPage(url, () => false)).toMatchObject({
      outcome: "OTHER_ANSWER",
      status: 403,
    });
    answer = (_req, res) => res.end("<h1>Hello</h1>");
    expect(await reach(url)).toBe("OTHER_ANSWER");
    answer = (_req, res) =>
      res.writeHead(302, { location: "http://elsewhere.example/" }).end();
    expect(await reach(url)).toBe("OTHER_SITE");
    answer = (req) => void req.socket.destroy();
    expect(await reach(url)).toBe("REFUSED");
  });

  it("never opens an address inside a network, however it is written", async () => {
    let hits = 0;
    const url = await serve((_req, res) => {
      hits++;
      res.end();
    });
    const { port } = new URL(url);
    for (const host of [
      "127.0.0.1",
      "localhost",
      "2130706433",
      "[::ffff:127.0.0.1]",
    ])
      expect((await reachSignInPage(`http://${host}:${port}`)).outcome).toBe(
        "INTERNAL_ADDRESS",
      );
    expect(hits).toBe(0);
    for (const ip of [
      "10.1.2.3",
      "100.64.0.1",
      "169.254.169.254",
      "172.31.0.1",
      "192.168.1.1",
      "::1",
      "fd12::1",
      "fe80::1",
      "64:ff9b::a00:1",
      "2002:a00:1::",
    ])
      expect(isInternalAddress(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"])
      expect(isInternalAddress(ip)).toBe(false);
  });
});
