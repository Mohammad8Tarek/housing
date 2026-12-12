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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  BACKUP_FORMAT,
  FORMAT_VERSION,
  BackupFormatError,
  RestoreError,
  backupProperty,
  connect,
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

  it("names files with the DD-MM-YYYY date", () => {
    expect(defaultBackupFileName(3, new Date(2026, 11, 5, 9, 7))).toBe(
      "property-3_05-12-2026_0907.backup.gz",
    );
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

  it("backs up the tenant schema, the property's public rows and its property row, but no accounts", async () => {
    const r = await verifyBackup(backupFile);
    const count = (k: string) => r.tables.find((t) => t.key === k)?.rowCount;
    expect(count("tenant.rooms")).toBe(30);
    expect(count("tenant.profiles")).toBe(1200);
    expect(count("public.profiles")).toBe(2);
    expect(count("public.properties")).toBe(1);
    expect(r.tables.some((t) => t.key.endsWith(".users"))).toBe(false);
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
    // Another property and the accounts table are untouched.
    expect(await snapshot(2)).toBe(otherBefore);
    expect(
      (await q("SELECT username FROM public.users WHERE id = 1"))[0]?.username,
    ).toBe("u1-new-password");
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
});
