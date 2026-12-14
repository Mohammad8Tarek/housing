/**
 * The Android app presents its portal session by X-Session-Id header. That
 * session must be adopted under its own id, so that:
 *  - logout (req.session.destroy) deletes it and the token stops working;
 *  - requests don't create a new session row each time.
 * Uses the real express-session middleware with a MemoryStore.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import session from "express-session";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { headerSessionId, restoreHeaderPortalSession } from "../header-session";

describe("header (X-Session-Id) portal sessions", () => {
  let server: Server;
  let base: string;
  const store = new session.MemoryStore();

  function storeSize(): Promise<number> {
    return new Promise((resolve, reject) =>
      store.length((err, n) => (err ? reject(err) : resolve(n ?? 0))),
    );
  }

  beforeAll(async () => {
    const app = express();
    const sessionMiddleware = session({
      name: "sunrise.sid",
      secret: "test-secret",
      store,
      resave: false,
      saveUninitialized: false,
      rolling: true,
    });
    const restore = restoreHeaderPortalSession(store as any);
    app.use((req, res, next) =>
      sessionMiddleware(req, res, () => restore(req, res, next)),
    );
    app.use(express.json());

    app.post("/login", (req, res) => {
      (req.session as any).portal = { profileDbId: 7, propertyId: 1 };
      req.session.save(() => res.json({ sessionId: req.sessionID }));
    });
    app.post("/login-admin", (req, res) => {
      (req.session as any).userId = 1;
      req.session.save(() => res.json({ sessionId: req.sessionID }));
    });
    app.get("/me", (req, res) => {
      const portal = (req.session as any)?.portal;
      if (!portal) {
        res.status(401).json({ ok: false });
        return;
      }
      res.json({ ok: true, sid: req.sessionID, sessionIdProp: req.session.id });
    });
    app.get("/whoami-admin", (req, res) => {
      res.json({ userId: (req.session as any)?.userId ?? null });
    });
    app.post("/logout", (req, res) => {
      req.session.destroy(() => res.json({ ok: true }));
    });

    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("restores the session under its own id without minting new rows", async () => {
    const { sessionId }: any = await (
      await fetch(`${base}/login`, { method: "POST" })
    ).json();
    expect(typeof sessionId).toBe("string");
    const before = await storeSize();

    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${base}/me`, {
        headers: { "X-Session-Id": sessionId },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.sid).toBe(sessionId);
      expect(body.sessionIdProp).toBe(sessionId);
    }
    expect(await storeSize()).toBe(before);
  });

  it("logout with the header revokes that session", async () => {
    const { sessionId }: any = await (
      await fetch(`${base}/login`, { method: "POST" })
    ).json();
    const headers = { "X-Session-Id": sessionId };

    expect((await fetch(`${base}/me`, { headers })).status).toBe(200);
    const out = await fetch(`${base}/logout`, { method: "POST", headers });
    expect(out.status).toBe(200);

    expect((await fetch(`${base}/me`, { headers })).status).toBe(401);
    const stored = await new Promise((resolve) =>
      store.get(sessionId, (_err, sess) => resolve(sess ?? null)),
    );
    expect(stored).toBeNull();
  });

  it("also accepts Authorization: Bearer <sid>", async () => {
    const { sessionId }: any = await (
      await fetch(`${base}/login`, { method: "POST" })
    ).json();
    const res = await fetch(`${base}/me`, {
      headers: { Authorization: `Bearer ${sessionId}` },
    });
    expect(res.status).toBe(200);
  });

  it("never restores an admin session from a header", async () => {
    const { sessionId }: any = await (
      await fetch(`${base}/login-admin`, { method: "POST" })
    ).json();
    const res = await fetch(`${base}/whoami-admin`, {
      headers: { "X-Session-Id": sessionId },
    });
    expect(((await res.json()) as any).userId).toBeNull();
  });
});

describe("headerSessionId", () => {
  const req = (headers: Record<string, string>) => ({ headers }) as any;

  it("ignores empty and placeholder values", () => {
    for (const v of ["", "undefined", "null", "session_active"]) {
      expect(headerSessionId(req({ "x-session-id": v }))).toBeNull();
    }
  });

  it("unwraps a signed cookie value", () => {
    expect(
      headerSessionId(req({ "x-session-id": "s%3Aabc123.signature" })),
    ).toBe("abc123");
    expect(headerSessionId(req({ "x-session-id": "s:abc123.sig" }))).toBe(
      "abc123",
    );
    expect(headerSessionId(req({ "x-session-id": "s%3A%E0%A4%A" }))).toBeNull();
  });
});
