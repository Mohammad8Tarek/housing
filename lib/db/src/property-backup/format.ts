/**
 * Property backup file format (نسخة احتياطية لعقار واحد).
 *
 * A backup is a gzip-compressed NDJSON file. Every line is one JSON value:
 *
 *   1. header      { kind: "header", format, formatVersion, createdAt, property, tables[] }
 *   2. per table   { kind: "table", key }            -- start of a table section
 *                  <one line per row: the row as JSON, exactly as Postgres'
 *                   to_jsonb() printed it, never re-encoded in JavaScript>
 *                  { kind: "table-end", key, rowCount, sha256 }
 *   3. end         { kind: "end", tableCount, totalRows }
 *
 * Rows are written as the server printed them so bigint/numeric values never
 * lose precision in JavaScript, and they are restored with
 * jsonb_populate_recordset(), which converts every column back to its type.
 *
 * Bump FORMAT_VERSION whenever the layout above changes. A reader refuses a
 * file whose version it does not know instead of guessing.
 *
 * Version 2 adds the property's user accounts (scopes "property-users" and
 * "property-user-child"). Version 1 files are still read and restored; they
 * simply carry no users, so a restore from them leaves accounts alone.
 *
 * The file can also be wrapped in a passphrase-encrypted envelope (see
 * crypto.ts); the gzip NDJSON described here is what is inside it.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

export const BACKUP_FORMAT = "sunrise-housing.property-backup";
export const FORMAT_VERSION = 2;
/** Oldest version this code still reads. */
export const MIN_FORMAT_VERSION = 1;

/** Where a table's rows live, and how they are selected for one property. */
export type TableScope =
  /** every row of a table in the property's own tenant schema */
  | "tenant"
  /** rows of a shared public table WHERE property_id = <property id> */
  | "public-by-property"
  /** the property's own row in public.properties (restored by UPDATE, never deleted) */
  | "property-row"
  /**
   * the property's user accounts in public.users (property_id = id or id in
   * property_ids), without System Super Admin accounts. Restored by upsert,
   * never deleted: see restore.ts for the rules.
   */
  | "property-users"
  /** rows of user_mfa / password_history / user_signatures for those users */
  | "property-user-child";

export const TABLE_SCOPES = [
  "tenant",
  "public-by-property",
  "property-row",
  "property-users",
  "property-user-child",
] as const satisfies readonly TableScope[];

const columnSchema = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
});

const tableSchema = z.object({
  key: z.string().min(1),
  schema: z.string().min(1),
  name: z.string().min(1),
  scope: z.enum(TABLE_SCOPES),
  columns: z.array(columnSchema).min(1),
});

export const headerSchema = z.object({
  kind: z.literal("header"),
  format: z.literal(BACKUP_FORMAT),
  formatVersion: z.number().int().positive(),
  createdAt: z.string().min(1),
  sourceDatabase: z.string(),
  serverVersion: z.string(),
  property: z.object({
    id: z.number().int().positive(),
    name: z.string().nullable(),
    schemaName: z.string().nullable(),
  }),
  tables: z.array(tableSchema),
});

export type BackupColumn = z.infer<typeof columnSchema>;
export type BackupTable = z.infer<typeof tableSchema>;
export type BackupHeader = z.infer<typeof headerSchema>;

const tableStartSchema = z.object({
  kind: z.literal("table"),
  key: z.string(),
});
const tableEndSchema = z.object({
  kind: z.literal("table-end"),
  key: z.string(),
  rowCount: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const endSchema = z.object({
  kind: z.literal("end"),
  tableCount: z.number().int().nonnegative(),
  totalRows: z.number().int().nonnegative(),
});

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupFormatError";
  }
}

/** Parses and checks the first line of a backup file. */
export function parseHeader(line: string | undefined): BackupHeader {
  if (!line) throw new BackupFormatError("Backup file is empty.");
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new BackupFormatError(
      "Not a property backup file (first line is not JSON).",
    );
  }
  const obj = raw as Record<string, unknown>;
  if (obj?.["format"] !== BACKUP_FORMAT) {
    throw new BackupFormatError(
      "Not a property backup file (unknown format marker).",
    );
  }
  const version = obj["formatVersion"];
  if (typeof version === "number" && version > FORMAT_VERSION) {
    throw new BackupFormatError(
      `Backup format version ${version} is newer than this tool supports (${FORMAT_VERSION}). Update the code first.`,
    );
  }
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < MIN_FORMAT_VERSION
  ) {
    throw new BackupFormatError(
      `Unsupported backup format version: ${String(version)}.`,
    );
  }
  const parsed = headerSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BackupFormatError(
      `Backup header is invalid: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  }
  const keys = new Set<string>();
  for (const t of parsed.data.tables) {
    if (keys.has(t.key)) {
      throw new BackupFormatError(`Backup header lists table ${t.key} twice.`);
    }
    keys.add(t.key);
  }
  return parsed.data;
}

/** Incremental checksum + counter for the rows of one table section. */
export class TableDigest {
  private hash = createHash("sha256");
  rowCount = 0;
  add(rowLine: string): void {
    this.hash.update(rowLine);
    this.hash.update("\n");
    this.rowCount++;
  }
  digest(): string {
    return this.hash.digest("hex");
  }
}

export type BackupLine =
  | { kind: "table"; key: string }
  | { kind: "table-end"; key: string; rowCount: number; sha256: string }
  | { kind: "end"; tableCount: number; totalRows: number }
  | { kind: "row"; text: string };

/**
 * Classifies a body line. Marker lines are written by JSON.stringify, which
 * puts no space after the colon ({"kind":"table",...}). Row lines are printed
 * by Postgres' jsonb output, which always does ({"id": 1, ...}), so a row can
 * never be mistaken for a marker, even for a table with a "kind" column.
 */
export function classifyLine(line: string): BackupLine {
  if (line.startsWith('{"kind":"')) {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const k = obj["kind"];
    if (k === "table" && Object.keys(obj).length === 2) {
      return tableStartSchema.parse(obj);
    }
    if (k === "table-end" && Object.keys(obj).length === 4) {
      return tableEndSchema.parse(obj);
    }
    if (k === "end" && Object.keys(obj).length === 3) {
      return endSchema.parse(obj);
    }
  }
  return { kind: "row", text: line };
}

/** Writer-side marker lines (kept here so reader and writer share one shape). */
export const markers = {
  tableStart: (key: string) => JSON.stringify({ kind: "table", key }),
  tableEnd: (key: string, rowCount: number, sha256: string) =>
    JSON.stringify({ kind: "table-end", key, rowCount, sha256 }),
  end: (tableCount: number, totalRows: number) =>
    JSON.stringify({ kind: "end", tableCount, totalRows }),
};

/** property-3_12-12-2026_1405.backup.gz (DD-MM-YYYY, see AGENTS.md rule 7). */
export function defaultBackupFileName(propertyId: number, at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `property-${propertyId}_${p(at.getDate())}-${p(at.getMonth() + 1)}-${at.getFullYear()}_${p(at.getHours())}${p(at.getMinutes())}.backup.gz`;
}
