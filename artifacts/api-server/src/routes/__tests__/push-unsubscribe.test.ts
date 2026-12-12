/**
 * POST /push/unsubscribe removes only the signed-in resident's own
 * subscription: the delete is filtered by endpoint AND the caller's profile,
 * inside the caller's property. No database: the tenant db is a fake that
 * records the delete, and the condition is rendered to SQL to check it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { PgDialect } from "drizzle-orm/pg-core";

const deletes: Array<{ propertyId: number; where: any }> = [];

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    withTenant: async (propertyId: number, cb: (db: any) => unknown) =>
      cb({
        delete: () => ({
          where: async (where: unknown) => {
            deletes.push({ propertyId, where });
          },
        }),
      }),
  };
});

// The test acts as resident #42 of property 7.
vi.mock("../portal-auth/shared.js", () => ({
  portalSession: (req: any) => req.session?.portal,
  requirePortalAuth: (req: any, _res: any, next: any) => {
    req.session = {
      portal: {
        profileDbId: 42,
        profileId: "E42",
        propertyId: 7,
        fullName: "Test Resident",
      },
    };
    next();
  },
}));

describe("POST /push/unsubscribe", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const { default: router } = await import("../push-notifications.js");
    const app = express();
    app.use(express.json());
    app.use("/api/push", router);
    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("deletes only the caller's own subscription for that endpoint", async () => {
    deletes.length = 0;
    const endpoint = "https://push.example.test/sub/abc";
    const res = await fetch(`${base}/api/push/unsubscribe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
    expect(res.status).toBe(200);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].propertyId).toBe(7);

    const q = new PgDialect().sqlToQuery(deletes[0].where);
    expect(q.sql).toContain('"endpoint" = $1');
    expect(q.sql).toContain('"profile_id" = $2');
    expect(q.params).toEqual([endpoint, 42]);
  });
});
