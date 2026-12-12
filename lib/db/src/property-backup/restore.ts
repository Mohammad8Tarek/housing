/**
 * restoreProperty — puts one property's data back from a backup file.
 *
 * Safety:
 *  - The whole file is read and checked (format version, checksums, end
 *    marker) before the database is touched.
 *  - The backup must belong to the same property id, and (unless allowed)
 *    the same property name, so a file cannot overwrite another hotel.
 *  - Every table and column in the backup must exist in the database; a
 *    backup from a newer schema is refused instead of silently dropping data.
 *  - Everything runs in ONE transaction: any error rolls back and the
 *    property's current data stays exactly as it was. --dry-run does the
 *    full restore, checks it, then rolls back.
 *  - Only this property's rows are replaced: its tenant schema tables, its
 *    rows (property_id = id) in shared public tables, and its own
 *    public.properties row (updated in place, never deleted, so ON DELETE
 *    CASCADE rules elsewhere never fire). Other properties are untouched.
 *  - Shared id sequences are only ever moved forward, never back.
 */
import {
  BackupFormatError,
  type BackupHeader,
  type BackupTable,
} from "./format.js";
import {
  EXCLUDED_TABLES,
  getProperty,
  listTables,
  orderByForeignKeys,
  qi,
  qualified,
  type CatalogTable,
  type Queryable,
} from "./catalog.js";
import { readBackup, verifyBackup } from "./reader.js";

export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestoreError";
  }
}

export interface RestoreOptions {
  /** id of the property to restore into; must match the backup */
  propertyId: number;
  /** run the whole restore and its checks, then roll back */
  dryRun?: boolean;
  /** accept a backup whose property name differs from the database's */
  allowNameMismatch?: boolean;
  /** max time to wait for table locks (default 15s) */
  lockTimeout?: string;
}

export interface RestoreResult {
  dryRun: boolean;
  propertyId: number;
  backupCreatedAt: string;
  tables: { key: string; rowCount: number }[];
  totalRows: number;
  warnings: string[];
}

interface Target {
  backup: BackupTable;
  table: CatalogTable;
  /** columns written on insert/update */
  columns: string[];
}

export async function restoreProperty(
  client: Queryable,
  file: string,
  options: RestoreOptions,
): Promise<RestoreResult> {
  const verified = await verifyBackup(file);
  const header = verified.header;
  if (header.property.id !== options.propertyId) {
    throw new RestoreError(
      `This backup is for property ${header.property.id}, not property ${options.propertyId}.`,
    );
  }

  const warnings: string[] = [];
  let began = false;
  try {
    await client.query("BEGIN");
    began = true;
    await client.query("SET LOCAL statement_timeout = 0");
    await client.query(
      `SET LOCAL lock_timeout = '${(options.lockTimeout ?? "15s").replace(/[^0-9a-z]/gi, "")}'`,
    );

    const property = await getProperty(client, options.propertyId);
    if (!property) {
      throw new RestoreError(
        `Property ${options.propertyId} does not exist in this database. Restore only works into an existing property.`,
      );
    }
    const backupName = (header.property.name ?? "").trim();
    const dbName = (property.name ?? "").trim();
    if (
      backupName &&
      dbName &&
      backupName !== dbName &&
      !options.allowNameMismatch
    ) {
      throw new RestoreError(
        `The backup is for "${backupName}" but property ${property.id} here is "${dbName}". Re-run with --allow-name-mismatch only if this is intended.`,
      );
    }

    const targets = await resolveTargets(
      client,
      header,
      property.tenantSchema,
      warnings,
    );

    // Block writes to these tables until COMMIT/ROLLBACK (reads still work).
    const lockList = [
      ...new Set(targets.map((t) => qualified(t.table.schema, t.table.name))),
    ];
    if (lockList.length > 0) {
      await client.query(
        `LOCK TABLE ${lockList.join(", ")} IN SHARE ROW EXCLUSIVE MODE`,
      );
    }

    // Delete children before parents.
    const ordered = await orderByForeignKeys(
      client,
      targets.map((t) => ({
        ...t,
        oid: t.table.oid,
        name: t.table.name,
        schema: t.table.schema,
      })),
    );
    for (const t of [...ordered].reverse()) {
      const rel = qualified(t.table.schema, t.table.name);
      if (t.backup.scope === "tenant") {
        await client.query(`DELETE FROM ${rel}`);
      } else if (t.backup.scope === "public-by-property") {
        await client.query(`DELETE FROM ${rel} WHERE property_id = $1`, [
          property.id,
        ]);
      }
    }

    // Insert rows in file order (parents first, as written by backup).
    const byKey = new Map(targets.map((t) => [t.backup.key, t]));
    for await (const ev of readBackup(file)) {
      if (ev.type !== "rows") continue;
      const t = byKey.get(ev.table.key);
      if (!t) continue;
      await writeRows(client, t, ev.rows, property.id);
    }

    for (const t of targets) {
      if (t.backup.scope !== "property-row")
        await bumpSequences(client, t.table);
    }

    // Final check: what the database now holds matches the backup.
    for (const t of targets) {
      const expected =
        verified.tables.find((x) => x.key === t.backup.key)?.rowCount ?? 0;
      if (t.backup.scope === "property-row") continue;
      const rel = qualified(t.table.schema, t.table.name);
      const { rows } = await client.query<{ n: string }>(
        t.backup.scope === "tenant"
          ? `SELECT count(*)::text AS n FROM ${rel}`
          : `SELECT count(*)::text AS n FROM ${rel} WHERE property_id = $1`,
        t.backup.scope === "tenant" ? [] : [property.id],
      );
      if (Number(rows[0]?.n) !== expected) {
        throw new RestoreError(
          `Row count check failed for ${t.backup.key}: expected ${expected}, found ${rows[0]?.n}.`,
        );
      }
    }

    await client.query(options.dryRun ? "ROLLBACK" : "COMMIT");
    began = false;
    return {
      dryRun: Boolean(options.dryRun),
      propertyId: property.id,
      backupCreatedAt: header.createdAt,
      tables: verified.tables,
      totalRows: verified.totalRows,
      warnings,
    };
  } catch (err) {
    if (began) await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function resolveTargets(
  client: Queryable,
  header: BackupHeader,
  tenantSchema: string | null,
  warnings: string[],
): Promise<Target[]> {
  const publicTables = new Map(
    (await listTables(client, "public")).map((t) => [t.name, t]),
  );
  const tenantTables = new Map(
    tenantSchema
      ? (await listTables(client, tenantSchema)).map((t) => [t.name, t])
      : [],
  );
  const problems: string[] = [];
  const targets: Target[] = [];

  for (const b of header.tables) {
    const table =
      b.scope === "tenant"
        ? tenantTables.get(b.name)
        : publicTables.get(b.name);
    if (b.scope === "tenant" && !tenantSchema) {
      problems.push(
        `the property has no tenant schema here, but the backup has ${b.key}`,
      );
      continue;
    }
    if (!table) {
      problems.push(`table ${b.key} is missing in this database`);
      continue;
    }
    if (
      b.scope === "public-by-property" &&
      !table.columns.some((c) => c.name === "property_id")
    ) {
      problems.push(
        `table ${b.key} has no property_id column in this database`,
      );
      continue;
    }
    const targetCols = new Map(table.columns.map((c) => [c.name, c]));
    const backupCols = new Set(b.columns.map((c) => c.name));
    for (const c of b.columns) {
      const tc = targetCols.get(c.name);
      if (!tc) {
        problems.push(
          `column ${b.key}.${c.name} is in the backup but not in this database`,
        );
      } else if (tc.type !== c.type) {
        warnings.push(
          `${b.key}.${c.name}: type ${c.type} in backup, ${tc.type} here (converted)`,
        );
      }
    }
    if (b.scope !== "property-row") {
      for (const tc of table.columns) {
        if (
          !backupCols.has(tc.name) &&
          tc.notNull &&
          !tc.hasDefault &&
          !tc.generated
        ) {
          problems.push(
            `column ${b.key}.${tc.name} is required here but not in the backup`,
          );
        }
      }
    }
    const skip =
      b.scope === "property-row"
        ? new Set(["id", "schema_name"])
        : new Set<string>();
    const columns = b.columns
      .map((c) => c.name)
      .filter(
        (n) =>
          !skip.has(n) && targetCols.has(n) && !targetCols.get(n)!.generated,
      );
    targets.push({ backup: b, table, columns });
  }

  if (problems.length > 0) {
    throw new RestoreError(
      `The backup does not match this database's structure, nothing was changed:\n - ${problems.join("\n - ")}`,
    );
  }

  const inBackup = new Set(
    header.tables.filter((t) => t.scope === "tenant").map((t) => t.name),
  );
  for (const name of tenantTables.keys()) {
    if (!inBackup.has(name) && !EXCLUDED_TABLES.has(name)) {
      warnings.push(
        `tenant.${name} is not in the backup and was left as it is`,
      );
    }
  }
  return targets;
}

async function writeRows(
  client: Queryable,
  t: Target,
  rows: string[],
  propertyId: number,
): Promise<void> {
  const rel = qualified(t.table.schema, t.table.name);
  const cols = t.columns.map(qi).join(", ");
  if (t.backup.scope === "property-row") {
    if (rows.length !== 1) {
      throw new BackupFormatError(
        "The backup must hold exactly one property row.",
      );
    }
    if (t.columns.length === 0) return;
    const res = await client.query(
      `UPDATE ${rel} AS p SET (${cols}) = (SELECT ${cols} FROM jsonb_populate_record(NULL::${rel}, $1::jsonb))
        WHERE p.id = $2`,
      [rows[0], propertyId],
    );
    if (res.rowCount !== 1)
      throw new RestoreError("Could not update the property row.");
    return;
  }
  const json = `[${rows.join(",")}]`;
  const guard =
    t.backup.scope === "public-by-property" ? "WHERE r.property_id = $2" : "";
  const res = await client.query(
    `INSERT INTO ${rel} (${cols}) OVERRIDING SYSTEM VALUE
       SELECT ${t.columns.map((c) => `r.${qi(c)}`).join(", ")}
         FROM jsonb_populate_recordset(NULL::${rel}, $1::jsonb) AS r ${guard}`,
    guard ? [json, propertyId] : [json],
  );
  if (res.rowCount !== rows.length) {
    throw new RestoreError(
      `Backup rows for ${t.backup.key} belong to another property; nothing was changed.`,
    );
  }
}

/** Moves every id sequence used by this table up to its max id (never down). */
async function bumpSequences(
  client: Queryable,
  table: CatalogTable,
): Promise<void> {
  const rel = qualified(table.schema, table.name);
  const { rows } = await client.query<{ col: string; seq: string | null }>(
    `SELECT a.attname AS col,
            COALESCE(
              pg_get_serial_sequence($1, a.attname),
              substring(pg_get_expr(d.adbin, d.adrelid) from 'nextval\\(''([^'']+)''')
            ) AS seq
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
    [rel],
  );
  for (const r of rows) {
    if (!r.seq) continue;
    await client.query(
      `SELECT setval($1::regclass, m)
         FROM (SELECT GREATEST(COALESCE(pg_sequence_last_value($1::regclass), 0),
                               COALESCE((SELECT max(${qi(r.col)})::bigint FROM ${rel}), 0)) AS m) x
        WHERE m > 0`,
      [r.seq],
    );
  }
}
