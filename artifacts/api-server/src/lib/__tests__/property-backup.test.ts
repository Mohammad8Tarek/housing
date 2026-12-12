/**
 * Per-property backup/restore (lib/db/src/property-backup).
 *
 * The file-format tests always run. The database tests need a Postgres
 * server and self-skip without one: set PROPERTY_BACKUP_TEST_DATABASE_URL to
 * an admin connection string (e.g. postgresql://postgres:pw@localhost:5432/postgres).
 * They create a throwaway database, apply the real master schema migration,
 * and drop the database afterwards. Never point this at production.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createWriteStream } from "node:fs";
import {
  BACKUP_FORMAT,
  FORMAT_VERSION,
  BackupFormatError,
  BackupPassphraseError,
  RestoreError,
  backupProperty,
  checkPassphraseStrength,
  connect,
  createEncryptStream,
  detectBackupFile,
  defaultBackupFileName,
  markers,
  parseHeader,
  restoreProperty,
  verifyBackup,
} from "@workspace/db/property-backup";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "property-backup-test-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const sha = (rows: string[]) => {
  const h = createHash("sha256");
  for (const r of rows) h.update(`${r}\n`);
  return h.digest("hex");
};

function header(overrides: Record<string, unknown> = {}) {
  return {
    kind: "header",
    format: BACKUP_FORMAT,
    formatVersion: FORMAT_VERSION,
    createdAt: "2026-12-12T10:00:00.000Z",
    sourceDatabase: "test",
    serverVersion: "16",
    property: { id: 3, name: "Taal", schemaName: "taal_housing" },
    tables: [
      {
        key: "tenant.rooms",
        schema: "taal_housing",
        name: "rooms",
        scope: "tenant",
        columns: [
          { name: "id", type: "integer" },
          { name: "kind", type: "text" },
        ],
      },
    ],
    ...overrides,
  };
}

// Rows as Postgres prints jsonb: a space after every colon.
const ROWS = ['{"id": 1, "kind": "table"}', '{"id": 2, "kind": "end"}'];

async function writeBackup(name: string, lines: string[]): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, gzipSync(lines.join("\n") + "\n"));
  return file;
}

function validLines(rows = ROWS): string[] {
  return [
    JSON.stringify(header()),
    markers.tableStart("tenant.rooms"),
    ...rows,
    markers.tableEnd("tenant.rooms", rows.length, sha(rows)),
    markers.end(1, rows.length),
  ];
}

describe("property backup file format", () => {
  it("accepts a valid file, including rows that have a 'kind' column", async () => {
    const r = await verifyBackup(await writeBackup("ok.gz", validLines()));
    expect(r.header.property.id).toBe(3);
    expect(r.tables).toEqual([{ key: "tenant.rooms", rowCount: 2 }]);
    expect(r.totalRows).toBe(2);
  });

  it("rejects a file that is not a property backup", () => {
    expect(() => parseHeader(undefined)).toThrow(BackupFormatError);
    expect(() => parseHeader("not json")).toThrow(/not JSON/);
    expect(() => parseHeader(JSON.stringify({ format: "pg_dump" }))).toThrow(
      /unknown format/,
    );
  });

  it("refuses a newer format version instead of guessing", () => {
    expect(() =>
      parseHeader(
        JSON.stringify(header({ formatVersion: FORMAT_VERSION + 1 })),
      ),
    ).toThrow(/newer than this tool supports/);
  });

  it("rejects an invalid header", () => {
    expect(() =>
      parseHeader(JSON.stringify(header({ property: { id: "x" } }))),
    ).toThrow(/header is invalid/);
  });

  it("detects an edited row through the table checksum", async () => {
    const lines = validLines();
    lines[2] = '{"id": 1, "kind": "edited"}';
    const file = await writeBackup("edited.gz", lines);
    await expect(verifyBackup(file)).rejects.toThrow(/Checksum mismatch/);
  });

  it("detects a truncated file", async () => {
    const file = await writeBackup("truncated.gz", validLines().slice(0, -1));
    await expect(verifyBackup(file)).rejects.toThrow(/truncated/);
    const cut = await writeBackup("cut.gz", validLines().slice(0, 3));
    await expect(verifyBackup(cut)).rejects.toThrow(/truncated/);
  });

  it("detects data after the end marker and a damaged gzip stream", async () => {
    const extra = await writeBackup("extra.gz", [...validLines(), "{}"]);
    await expect(verifyBackup(extra)).rejects.toThrow(/after its end marker/);
    const bad = path.join(dir, "bad.gz");
    const gz = gzipSync(validLines().join("\n"));
    await writeFile(bad, gz.subarray(0, gz.length - 12));
    await expect(verifyBackup(bad)).rejects.toThrow(BackupFormatError);
  });

  it("still reads version 1 files (made before accounts were included)", async () => {
    const lines = validLines();
    lines[0] = JSON.stringify(header({ formatVersion: 1 }));
    const r = await verifyBackup(await writeBackup("v1.gz", lines));
    expect(r.header.formatVersion).toBe(1);
  });

  it("names files with the DD-MM-YYYY date", () => {
    expect(defaultBackupFileName(3, new Date(2026, 11, 5, 9, 7))).toBe(
      "property-3_05-12-2026_0907.backup.gz",
    );
  });
});

describe("property backup encryption", () => {
  const PASS = "a long enough passphrase";
  // A cheaper scrypt cost than real backups use, to keep the tests fast.
  const FAST = { logN: 12, r: 8, p: 1 };

  async function encrypted(name: string, passphrase = PASS): Promise<string> {
    const file = path.join(dir, name);
    const plain = gzipSync(validLines().join("\n") + "\n");
    await pipeline(
      Readable.from([plain]),
      await createEncryptStream(passphrase, FAST),
      createWriteStream(file),
    );
    return file;
  }

  it("reads an encrypted file with the right passphrase", async () => {
    const file = await encrypted("enc-ok.enc");
    expect(await detectBackupFile(file)).toBe("encrypted");
    const raw = await readFile(file);
    // Nothing readable is left in the file.
    expect(raw.includes(Buffer.from(BACKUP_FORMAT))).toBe(false);
    const r = await verifyBackup(file, { passphrase: PASS });
    expect(r.totalRows).toBe(2);
  });

  it("reports real read progress, ending at the file size", async () => {
    for (const [file, opts] of [
      [await encrypted("enc-progress.enc"), { passphrase: PASS }],
      [await writeBackup("plain-progress.gz", validLines()), {}],
    ] as const) {
      const size = (await stat(file)).size;
      const seen: number[] = [];
      await verifyBackup(file, {
        ...opts,
        onProgress: (done, total) => {
          expect(total).toBe(size);
          seen.push(done);
        },
      });
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.at(-1)).toBe(size);
      for (let i = 1; i < seen.length; i++) {
        expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]!);
      }
    }
  });

  it("asks for the passphrase and rejects a wrong one", async () => {
    const file = await encrypted("enc-pass.enc");
    await expect(verifyBackup(file)).rejects.toMatchObject({
      name: "BackupPassphraseError",
      problem: "required",
    });
    const wrong = verifyBackup(file, { passphrase: "not the passphrase" });
    await expect(wrong).rejects.toBeInstanceOf(BackupPassphraseError);
    await expect(
      verifyBackup(file, { passphrase: "not the passphrase" }),
    ).rejects.toMatchObject({ problem: "wrong" });
  });

  it("detects any change to the encrypted file", async () => {
    const file = await encrypted("enc-tamper.enc");
    const raw = await readFile(file);
    for (const at of [60, raw.length - 20, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[at] = copy[at]! ^ 0x01;
      const bad = path.join(dir, `enc-tamper-${at}.enc`);
      await writeFile(bad, copy);
      await expect(
        verifyBackup(bad, { passphrase: PASS }),
      ).rejects.toBeInstanceOf(BackupFormatError);
    }
    // A changed header (here the salt) is caught as well.
    const copy = Buffer.from(raw);
    copy[12] = copy[12]! ^ 0x01;
    const bad = path.join(dir, "enc-tamper-header.enc");
    await writeFile(bad, copy);
    await expect(
      verifyBackup(bad, { passphrase: PASS }),
    ).rejects.toBeInstanceOf(BackupFormatError);
    // A cut-off file too.
    const cut = path.join(dir, "enc-cut.enc");
    await writeFile(cut, raw.subarray(0, raw.length - 5));
    await expect(
      verifyBackup(cut, { passphrase: PASS }),
    ).rejects.toBeInstanceOf(BackupFormatError);
  });

  it("requires a passphrase of at least 10 characters", () => {
    expect(checkPassphraseStrength("short")).toMatch(/at least 10/);
    expect(checkPassphraseStrength(PASS)).toBeNull();
  });
});

// ─── Against a real Postgres ────────────────────────────────────────────────
const ADMIN_URL = process.env["PROPERTY_BACKUP_TEST_DATABASE_URL"];
const MASTER_SQL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../lib/db/src/migrations/20260904_complete_schema_and_constraints.sql",
);

type Client = Awaited<ReturnType<typeof connect>>;

describe.skipIf(!ADMIN_URL)("property backup and restore (Postgres)", () => {
  let admin: Client;
  let db: Client;
  let dbName: string;
  let backupFile: string;
  let original: string;

  const q = async (sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows;

  /** Text snapshot of everything that belongs to one property. */
  const snapshot = async (prop: 1 | 2) => {
    const schema = prop === 1 ? "taal_housing" : "el_waha_new";
    const parts: string[] = [];
    for (const t of ["rooms", "room_inventory", "profiles", "pb_types"]) {
      const rows = await q(
        `SELECT to_jsonb(t)::text AS r FROM ${schema}.${t} t ORDER BY 1`,
      );
      parts.push(`${t}:${rows.map((r) => r.r).join("|")}`);
    }
    const pub = await q(
      "SELECT to_jsonb(t)::text AS r FROM public.profiles t WHERE property_id = $1 ORDER BY 1",
      [prop],
    );
    const prow = await q(
      "SELECT to_jsonb(t)::text AS r FROM public.properties t WHERE id = $1",
      [prop],
    );
    parts.push(`public:${pub.map((r) => r.r).join("|")}`, `prop:${prow[0]?.r}`);
    return parts.join("\n");
  };

  const mutate = async () => {
    await q("DELETE FROM taal_housing.room_inventory WHERE id % 2 = 0");
    await q(
      "UPDATE taal_housing.profiles SET first_name = 'changed' WHERE id < 5",
    );
    await q("INSERT INTO taal_housing.rooms (room_number) VALUES ('NEW')");
    await q("DELETE FROM taal_housing.pb_types");
    await q(
      "DELETE FROM public.profiles WHERE property_id = 1 AND first_name = 'pub1'",
    );
    await q(
      "UPDATE public.properties SET display_name = 'renamed' WHERE id = 1",
    );
    await q(
      "UPDATE public.users SET username = 'u1-new-password' WHERE id = 1",
    );
  };

  beforeAll(async () => {
    admin = await connect(ADMIN_URL!);
    dbName = `pb_test_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    db = await connect(url.toString());

    await q(`CREATE TABLE public.properties (id serial PRIMARY KEY, name text, schema_name text);
             INSERT INTO public.properties (name, schema_name) VALUES ('Taal', 'taal_housing'), ('Waha', 'el_waha_new');
             CREATE SCHEMA taal_housing; CREATE SCHEMA el_waha_new;`);
    await db.query(await readFile(MASTER_SQL, "utf8"));
    await q("SET search_path TO public");

    for (const s of ["taal_housing", "el_waha_new"]) {
      // Types that are easy to get wrong in a JSON round trip.
      await q(`CREATE TABLE ${s}.pb_types (
                 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                 big bigint, money numeric(30,10), blob bytea, doc jsonb,
                 tags text[], at timestamptz, note text,
                 twice bigint GENERATED ALWAYS AS (big * 2) STORED)`);
      await q(
        `INSERT INTO ${s}.rooms (room_number) SELECT '${s}-R' || g FROM generate_series(1, 30) g`,
      );
      await q(
        `INSERT INTO ${s}.room_inventory (room_id, item_name) SELECT id, 'Bed' FROM ${s}.rooms`,
      );
      await q(
        `INSERT INTO ${s}.profiles (first_name, status) SELECT 'محمد ' || g, 'ACTIVE' FROM generate_series(1, 1200) g`,
      );
      await q(`INSERT INTO ${s}.pb_types (big, money, blob, doc, tags, at, note) VALUES
                 (9007199254740993, 12345678901234567890.0123456789, '\\x00ff10'::bytea,
                  '{"a": [1, 2.50, null], "ع": "نص"}', ARRAY['a', 'b"c', NULL], '2026-03-01 10:00:00+02', E'line\\nbreak')`);
    }
    await q(`INSERT INTO public.profiles (first_name, property_id, status) VALUES
               ('pub1', 1, 'ACTIVE'), ('pub2', 1, 'ACTIVE'), ('other', 2, 'ACTIVE')`);
    await q(
      "INSERT INTO public.users (username, property_id) VALUES ('u1', 1)",
    );
    await q(
      "UPDATE public.properties SET display_name = 'Taal Housing' WHERE id = 1",
    );

    backupFile = path.join(dir, "p1.backup.gz");
    await backupProperty(db, 1, backupFile);
    original = await snapshot(1);
  }, 120_000);

  afterAll(async () => {
    await db?.end().catch(() => {});
    if (admin) {
      await admin
        .query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
        .catch(() => {});
      await admin.end().catch(() => {});
    }
  });

  it("backs up the tenant schema, the property's public rows, its property row and its accounts", async () => {
    const r = await verifyBackup(backupFile);
    const count = (k: string) => r.tables.find((t) => t.key === k)?.rowCount;
    expect(count("tenant.rooms")).toBe(30);
    expect(count("tenant.profiles")).toBe(1200);
    expect(count("public.profiles")).toBe(2);
    expect(count("public.properties")).toBe(1);
    expect(count("public.users")).toBe(1);
    // Sessions and one-time reset tokens are never in a backup.
    expect(r.tables.some((t) => t.key.endsWith("user_sessions"))).toBe(false);
    expect(r.tables.some((t) => t.key.endsWith("password_reset_tokens"))).toBe(
      false,
    );
    expect(
      r.tables.some(
        (t) => t.key.startsWith("tenant.") && t.key.includes("waha"),
      ),
    ).toBe(false);
    // Big numbers stay exact because rows are never parsed by JavaScript.
    const text = gunzipSync(await readFile(backupFile)).toString();
    expect(text).toContain("9007199254740993");
    expect(text).toContain("12345678901234567890.0123456789");
  });

  it("reports exact row progress for a backup and 0 to 1 for a restore", async () => {
    const calls: [number, number][] = [];
    const r = await backupProperty(db, 1, path.join(dir, "p1-progress.gz"), {
      onProgress: (done, total) => calls.push([done, total]),
    });
    expect(calls[0]).toEqual([0, r.totalRows]);
    expect(calls.at(-1)).toEqual([r.totalRows, r.totalRows]);
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i]![0]).toBeGreaterThanOrEqual(calls[i - 1]![0]);
    }

    const shares: number[] = [];
    await restoreProperty(db, backupFile, {
      propertyId: 1,
      dryRun: true,
      onProgress: (f) => shares.push(f),
    });
    expect(shares.at(-1)).toBe(1);
    expect(shares.some((f) => f === 0.5)).toBe(true);
    for (let i = 1; i < shares.length; i++) {
      expect(shares[i]).toBeGreaterThanOrEqual(shares[i - 1]!);
    }
  }, 60_000);

  it("dry run changes nothing", async () => {
    await mutate();
    const before = await snapshot(1);
    const r = await restoreProperty(db, backupFile, {
      propertyId: 1,
      dryRun: true,
    });
    expect(r.dryRun).toBe(true);
    expect(await snapshot(1)).toBe(before);
  }, 60_000);

  it("restores exactly the backed-up data and leaves everything else alone", async () => {
    const otherBefore = await snapshot(2);
    expect(await snapshot(1)).not.toBe(original);
    await restoreProperty(db, backupFile, { propertyId: 1 });
    expect(await snapshot(1)).toBe(original);
    const types = await q(
      "SELECT big::text, money::text, encode(blob, 'hex') AS blob, doc->>'ع' AS ar, tags, twice::text FROM taal_housing.pb_types",
    );
    expect(types[0]).toEqual({
      big: "9007199254740993",
      money: "12345678901234567890.0123456789",
      blob: "00ff10",
      ar: "نص",
      tags: ["a", 'b"c', null],
      twice: "18014398509481986",
    });
    // Another property is untouched; the property's account is back.
    expect(await snapshot(2)).toBe(otherBefore);
    expect(
      (await q("SELECT username FROM public.users WHERE id = 1"))[0]?.username,
    ).toBe("u1");
    // Shared sequences only move forward: new rows don't collide.
    const max = (await q("SELECT max(id)::int AS m FROM taal_housing.rooms"))[0]
      ?.m;
    const added = (
      await q(
        "INSERT INTO taal_housing.rooms (room_number) VALUES ('after') RETURNING id",
      )
    )[0]?.id;
    expect(added).toBeGreaterThan(max);
    await q("INSERT INTO taal_housing.pb_types (big) VALUES (1)");
    await q("DELETE FROM taal_housing.rooms WHERE room_number = 'after'");
    await q("DELETE FROM taal_housing.pb_types WHERE big = 1");

    // Restoring again gives the same state (restore is repeatable).
    await restoreProperty(db, backupFile, { propertyId: 1 });
    expect(await snapshot(1)).toBe(original);
  }, 60_000);

  it("rolls everything back when the restore fails half way", async () => {
    await mutate();
    const before = await snapshot(1);
    // The backup holds a row this new rule rejects; inserts start before it fails.
    await q(
      "ALTER TABLE taal_housing.room_inventory ADD CONSTRAINT pb_test_no_beds CHECK (item_name <> 'Bed') NOT VALID",
    );
    try {
      await expect(
        restoreProperty(db, backupFile, { propertyId: 1 }),
      ).rejects.toThrow(/pb_test_no_beds/);
      expect(await snapshot(1)).toBe(before);
    } finally {
      await q(
        "ALTER TABLE taal_housing.room_inventory DROP CONSTRAINT pb_test_no_beds",
      );
    }
  }, 60_000);

  it("refuses a backup whose columns this database does not have", async () => {
    await q("ALTER TABLE taal_housing.rooms ADD COLUMN pb_extra text");
    const newer = path.join(dir, "newer.backup.gz");
    await backupProperty(db, 1, newer);
    await q("ALTER TABLE taal_housing.rooms DROP COLUMN pb_extra");
    const before = await snapshot(1);
    await expect(restoreProperty(db, newer, { propertyId: 1 })).rejects.toThrow(
      /tenant\.rooms\.pb_extra is in the backup but not in this database/,
    );
    expect(await snapshot(1)).toBe(before);
  }, 60_000);

  it("refuses another property's backup and a different hotel with the same id", async () => {
    await expect(
      restoreProperty(db, backupFile, { propertyId: 2 }),
    ).rejects.toThrow(RestoreError);
    await q(
      "UPDATE public.properties SET name = 'Some other hotel' WHERE id = 1",
    );
    try {
      await expect(
        restoreProperty(db, backupFile, { propertyId: 1 }),
      ).rejects.toThrow(/allow-name-mismatch/);
    } finally {
      await q("UPDATE public.properties SET name = 'Taal' WHERE id = 1");
    }
  }, 60_000);

  it("refuses a damaged file before touching the database", async () => {
    const lines = gunzipSync(await readFile(backupFile))
      .toString()
      .split("\n");
    const i = lines.findIndex((l) => l.includes("محمد 7"));
    lines[i] = lines[i]!.replace("محمد 7", "محمد X");
    const damaged = path.join(dir, "damaged.backup.gz");
    await writeFile(damaged, gzipSync(lines.join("\n")));
    const before = await snapshot(1);
    await expect(
      restoreProperty(db, damaged, { propertyId: 1 }),
    ).rejects.toThrow(/Checksum mismatch/);
    expect(await snapshot(1)).toBe(before);
  }, 60_000);
  it("puts the property's accounts back by the safe rules, from an encrypted file", async () => {
    const PASS = "users backup passphrase";
    await q(`INSERT INTO public.users (id, username, password_hash, property_id, property_ids, roles, status) VALUES
               (101, 'taal_mgr', 'hash-A', 1, '{1}', '{housing_manager}', 'active'),
               (102, 'shared', 'hash-B', 2, '{1,2}', '{viewer}', 'active'),
               (103, 'boss', 'hash-S', NULL, '{1}', '{super_admin}', 'active'),
               (104, 'waha_only', 'hash-W', 2, '{2}', '{viewer}', 'active'),
               (105, 'me_admin', 'hash-M', 1, '{1}', '{housing_manager}', 'active')`);
    await q(
      "INSERT INTO public.user_mfa (user_id, enabled) VALUES (101, true)",
    );
    await q(
      "INSERT INTO public.password_history (user_id, password_hash) VALUES (101, 'old-A')",
    );
    const file = path.join(dir, "users.backup.enc");
    const b = await backupProperty(db, 1, file, { passphrase: PASS });
    expect(b.encrypted).toBe(true);
    // u1, taal_mgr, shared, me_admin; never the System Super Admin.
    expect(b.userCount).toBe(4);
    const users = async () =>
      Object.fromEntries(
        (
          await q(
            "SELECT id, username, password_hash, property_id, property_ids::text AS ids, roles, status FROM public.users WHERE id > 100 ORDER BY id",
          )
        ).map((u) => [u.id, u]),
      );

    await q(
      "UPDATE public.users SET password_hash = 'hash-A2', roles = '{viewer}' WHERE id = 101",
    );
    await q("DELETE FROM public.users WHERE id = 102");
    await q(
      "UPDATE public.users SET password_hash = 'hash-S2' WHERE id IN (103, 105)",
    );
    await q("UPDATE public.users SET property_ids = '{2,1}' WHERE id = 104");
    await q(`INSERT INTO public.users (id, username, password_hash, property_id, property_ids, status)
               VALUES (106, 'newbie', 'h', 1, '{1}', 'active')`);
    await q("DELETE FROM public.user_mfa WHERE user_id = 101");

    const r = await restoreProperty(db, file, {
      propertyId: 1,
      passphrase: PASS,
      actorUserId: 105,
    });
    expect(r.users).toMatchObject({
      inBackup: 4,
      created: 1,
      skipped: 1,
      removedFromProperty: 2,
      deactivated: 1,
    });
    const u = await users();
    // Put back as in the backup.
    expect(u[101]).toMatchObject({
      password_hash: "hash-A",
      roles: ["housing_manager"],
      status: "active",
    });
    // Deleted account created again, for this property only.
    expect(u[102]).toMatchObject({
      username: "shared",
      password_hash: "hash-B",
      property_id: 1,
      ids: "{1}",
    });
    // System Super Admin and the admin running the restore: untouched.
    expect(u[103]).toMatchObject({ password_hash: "hash-S2", ids: "{1}" });
    expect(u[105]?.password_hash).toBe("hash-S2");
    // Joined after the backup: loses this property but keeps the other one.
    expect(u[104]).toMatchObject({
      property_id: 2,
      ids: "{2}",
      status: "active",
    });
    // Only in this property, added after the backup: inactive, not deleted.
    expect(u[106]).toMatchObject({ ids: "{}", status: "inactive" });
    expect(r.users!.sessionUserIds).toEqual([101, 104, 106]);
    // MFA and password history are back.
    expect(
      await q("SELECT enabled FROM public.user_mfa WHERE user_id = 101"),
    ).toEqual([{ enabled: true }]);
    expect(
      (
        await q(
          "SELECT password_hash FROM public.password_history WHERE user_id = 101",
        )
      ).map((x) => x.password_hash),
    ).toEqual(["old-A"]);
  }, 60_000);

  it("stops and changes nothing when a username now belongs to another account", async () => {
    const PASS = "users backup passphrase";
    const file = path.join(dir, "users.backup.enc");
    await q("DELETE FROM public.users WHERE id = 101");
    await q(`INSERT INTO public.users (id, username, property_id, property_ids)
               VALUES (120, 'TAAL_MGR', 2, '{2}')`);
    const before = await snapshot(1);
    try {
      await expect(
        restoreProperty(db, file, { propertyId: 1, passphrase: PASS }),
      ).rejects.toThrow(/taal_mgr/);
      expect(await snapshot(1)).toBe(before);
      expect(await q("SELECT id FROM public.users WHERE id = 101")).toEqual([]);
    } finally {
      await q("DELETE FROM public.users WHERE id = 120");
    }
  }, 60_000);
});
