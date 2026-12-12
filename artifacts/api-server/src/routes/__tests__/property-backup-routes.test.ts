/**
 * In-app property backup/restore routes (routes/property-backup.ts), end to
 * end over HTTP against a throwaway Postgres database. Self-skips unless
 * PROPERTY_BACKUP_TEST_DATABASE_URL is set (see lib/__tests__/property-backup.test.ts).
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

// Super admin when the test sends x-test-user: super; anyone else is refused.
vi.mock("../../middlewares/permissions.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireSuperAdmin: () => (req: any, res: any, next: any) => {
    if (req.headers["x-test-user"] === "super") return next();
    res.status(403).json({ code: "SUPER_ADMIN_REQUIRED" });
  },
}));
vi.mock("../../lib/activity-logger.js", () => ({
  logActivity: vi.fn(async () => {}),
}));
const revoked: number[] = [];
vi.mock("../../lib/session-revoke.js", () => ({
  revokeUserSessions: vi.fn(async (_req: unknown, id: number) => {
    revoked.push(id);
    return 1;
  }),
}));

const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);
const PASS = "route test passphrase";
const json = (r: Response): Promise<any> => r.json() as Promise<any>;

describe.skipIf(!ADMIN_URL)("property backup routes", () => {
  let server: Server;
  let base: string;
  let admin: any;
  let db: any;
  let dbName: string;
  let backupBytes: Buffer;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  const call = async (
    method: string,
    url: string,
    body?: unknown,
    opts: { user?: string; raw?: Buffer } = {},
  ) => {
    const headers: Record<string, string> = {
      "x-test-user": opts.user ?? "super",
    };
    let payload: string | Uint8Array | undefined;
    if (opts.raw) {
      headers["content-type"] = "application/octet-stream";
      payload = new Uint8Array(opts.raw);
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    return fetch(`${base}${url}`, { method, headers, body: payload });
  };

  const waitJob = async (jobId: string, user = "super") => {
    for (let i = 0; i < 300; i++) {
      const r = await call(
        "GET",
        `/api/properties/1/backup-jobs/${jobId}`,
        undefined,
        { user },
      );
      const j = await json(r);
      if (j.state !== "running") return j;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("job did not finish");
  };

  beforeAll(async () => {
    const { connect } = await import("@workspace/db/property-backup");
    admin = await connect(ADMIN_URL!);
    dbName = `pb_route_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env["DATABASE_URL"] = url.toString();
    db = await connect(url.toString());
    await q(`CREATE TABLE public.properties (id serial PRIMARY KEY, name text, schema_name text);
             INSERT INTO public.properties (name, schema_name) VALUES ('Taal', 'taal_housing'), ('Waha', 'el_waha_new');
             CREATE SCHEMA taal_housing; CREATE SCHEMA el_waha_new;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");
    await q(
      "INSERT INTO taal_housing.rooms (room_number) SELECT 'R' || g FROM generate_series(1, 20) g",
    );
    await q(`INSERT INTO public.users (id, username, password_hash, property_id, property_ids, roles, status) VALUES
               (1, 'super', 'hash-super', NULL, '{}', '{super_admin}', 'active'),
               (10, 'taal_mgr', 'hash-A', 1, '{1}', '{housing_manager}', 'active')`);

    const { default: router } = await import("../property-backup.js");
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.session = {
        userId: req.headers["x-test-user"] === "super" ? 1 : 2,
        username: "t",
      };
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

  it("refuses anyone who is not a System Super Admin", async () => {
    const r = await call(
      "POST",
      "/api/properties/1/backups",
      { passphrase: PASS },
      { user: "manager" },
    );
    expect(r.status).toBe(403);
    const u = await call(
      "POST",
      "/api/properties/1/restore/upload",
      undefined,
      {
        user: "manager",
        raw: Buffer.from("x"),
      },
    );
    expect(u.status).toBe(403);
  });

  it("refuses a short passphrase and an unknown property", async () => {
    const r = await call("POST", "/api/properties/1/backups", {
      passphrase: "short",
    });
    expect(r.status).toBe(400);
    expect((await json(r)).code).toBe("WEAK_PASSPHRASE");
    const n = await call("POST", "/api/properties/99/backups", {
      passphrase: PASS,
    });
    expect(n.status).toBe(404);
  });

  it("makes an encrypted backup the admin can download", async () => {
    const r = await call("POST", "/api/properties/1/backups", {
      passphrase: PASS,
    });
    expect(r.status).toBe(202);
    const { jobId } = await json(r);
    const job = await waitJob(jobId);
    expect(job).toMatchObject({
      state: "done",
      fileReady: true,
      progress: { phase: "backup", fraction: 1 },
    });
    expect(job.result.userCount).toBe(1);
    expect(job.fileName).toMatch(
      /^property-1_\d{2}-\d{2}-\d{4}_\d{4}\.backup\.enc$/,
    );
    // Nobody else can see or download it.
    const other = await call(
      "GET",
      `/api/properties/1/backup-jobs/${jobId}`,
      undefined,
      { user: "manager" },
    );
    expect(other.status).toBe(403);
    const f = await call("GET", `/api/properties/1/backup-jobs/${jobId}/file`);
    expect(f.status).toBe(200);
    expect(f.headers.get("content-disposition")).toContain(job.fileName);
    backupBytes = Buffer.from(await f.arrayBuffer());
    expect(backupBytes.subarray(0, 7).toString("latin1")).toBe("SHPBENC");
  }, 60_000);

  it("previews a restore without changing anything, and rejects a wrong passphrase", async () => {
    await q("DELETE FROM taal_housing.rooms WHERE id > 10");
    await q("UPDATE public.users SET password_hash = 'hash-A2' WHERE id = 10");
    const up = await call(
      "POST",
      "/api/properties/1/restore/upload",
      undefined,
      { raw: backupBytes },
    );
    expect(up.status).toBe(200);
    const { uploadId, encrypted } = await json(up);
    expect(encrypted).toBe(true);

    const bad = await call("POST", "/api/properties/1/restore/preview", {
      uploadId,
      passphrase: "wrong passphrase!",
    });
    const badJob = await waitJob((await json(bad)).jobId);
    expect(badJob).toMatchObject({
      state: "failed",
      error: { code: "WRONG_PASSPHRASE" },
    });

    const ok = await call("POST", "/api/properties/1/restore/preview", {
      uploadId,
      passphrase: PASS,
    });
    const job = await waitJob((await json(ok)).jobId);
    expect(job.state).toBe("done");
    expect(job.result).toMatchObject({
      currentName: "Taal",
      nameInBackup: "Taal",
      users: { inBackup: 1, updated: 1 },
    });
    expect(
      (await q("SELECT count(*)::int AS n FROM taal_housing.rooms"))[0].n,
    ).toBe(10);

    // Restoring needs the property name typed exactly.
    const wrongName = await call("POST", "/api/properties/1/restore", {
      uploadId,
      passphrase: PASS,
      confirmName: "taal",
    });
    expect(wrongName.status).toBe(400);
    expect((await json(wrongName)).code).toBe("CONFIRM_MISMATCH");

    const res = await call("POST", "/api/properties/1/restore", {
      uploadId,
      passphrase: PASS,
      confirmName: "Taal",
    });
    expect(res.status).toBe(202);
    const done = await waitJob((await json(res)).jobId);
    expect(done).toMatchObject({
      state: "done",
      fileReady: true,
      progress: { phase: "restore", fraction: 1 },
    });
    expect(done.fileName).toMatch(/_before-restore\.backup\.enc$/);
    expect(
      (await q("SELECT count(*)::int AS n FROM taal_housing.rooms"))[0].n,
    ).toBe(20);
    expect(
      (await q("SELECT password_hash FROM public.users WHERE id = 10"))[0]
        .password_hash,
    ).toBe("hash-A");
    expect(revoked).toEqual([10]);

    // The safety backup of the data before the restore can be downloaded.
    const safety = await call(
      "GET",
      `/api/properties/1/backup-jobs/${done.jobId}/file`,
    );
    expect(safety.status).toBe(200);
    expect(
      Buffer.from(await safety.arrayBuffer())
        .subarray(0, 7)
        .toString("latin1"),
    ).toBe("SHPBENC");

    // The upload is used up by the restore.
    const again = await call("POST", "/api/properties/1/restore/preview", {
      uploadId,
      passphrase: PASS,
    });
    expect(again.status).toBe(404);
  }, 60_000);

  it("rejects a file that is not a backup", async () => {
    const r = await call(
      "POST",
      "/api/properties/1/restore/upload",
      undefined,
      {
        raw: Buffer.from("hello, not a backup"),
      },
    );
    expect(r.status).toBe(400);
    expect((await json(r)).code).toBe("BAD_FILE");
  });
});
