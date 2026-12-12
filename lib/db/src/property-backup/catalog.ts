/**
 * Catalog lookups shared by backup and restore: which tables belong to a
 * property, their columns, and a foreign-key-safe order.
 */
import type pg from "pg";
import type { BackupColumn, BackupTable, TableScope } from "./format.js";

export type Queryable = Pick<pg.ClientBase, "query">;

/**
 * Tables that are never backed up or restored, in any schema:
 * accounts and credentials (restoring them would undo password changes and
 * revive revoked sign-ins), short-lived sessions and one-time tokens, and the
 * WhatsApp outbox (restoring it would send old messages again).
 */
export const EXCLUDED_TABLES: ReadonlySet<string> = new Set([
  "users",
  "user_mfa",
  "user_sessions",
  "user_signatures",
  "password_history",
  "password_reset_tokens",
  "user_password_reset_otps",
  "ws_sessions",
  "session",
  "whatsapp_outbox_queue",
  "role_templates",
  "app_config",
]);

const PG_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

/** Double-quotes an identifier for SQL. */
export function qi(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualified(schema: string, name: string): string {
  return `${qi(schema)}.${qi(name)}`;
}

export interface PropertyInfo {
  id: number;
  name: string | null;
  schemaName: string | null;
  /** tenant schema to back up whole, or null when the property has none */
  tenantSchema: string | null;
}

export async function getProperty(
  client: Queryable,
  propertyId: number,
): Promise<PropertyInfo | null> {
  const { rows } = await client.query<{
    id: number;
    name: string | null;
    schema_name: string | null;
  }>("SELECT id, name, schema_name FROM public.properties WHERE id = $1", [
    propertyId,
  ]);
  const row = rows[0];
  if (!row) return null;
  // Same fallback as withTenant() in ../index.ts.
  const raw = (row.schema_name ?? "").trim() || `prop_${row.id}`;
  if (!PG_IDENT.test(raw)) {
    throw new Error(`Property ${propertyId} has an invalid schema name.`);
  }
  let tenantSchema: string | null = null;
  if (raw !== "public") {
    const exists = await client.query(
      "SELECT 1 FROM pg_namespace WHERE nspname = $1",
      [raw],
    );
    if (exists.rows.length > 0) tenantSchema = raw;
  }
  return {
    id: Number(row.id),
    name: row.name,
    schemaName: row.schema_name,
    tenantSchema,
  };
}

interface CatalogColumn extends BackupColumn {
  generated: boolean;
  identityAlways: boolean;
  notNull: boolean;
  hasDefault: boolean;
}

export interface CatalogTable {
  schema: string;
  name: string;
  oid: number;
  columns: CatalogColumn[];
}

/** Ordinary and partitioned tables of a schema (partitions themselves are skipped). */
export async function listTables(
  client: Queryable,
  schema: string,
): Promise<CatalogTable[]> {
  const { rows } = await client.query<{
    oid: number;
    relname: string;
    attname: string;
    type: string;
    attgenerated: string;
    attidentity: string;
    attnotnull: boolean;
    atthasdef: boolean;
  }>(
    `SELECT c.oid::int AS oid, c.relname, a.attname,
            format_type(a.atttypid, a.atttypmod) AS type,
            a.attgenerated, a.attidentity, a.attnotnull, a.atthasdef
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      ORDER BY c.relname, a.attnum`,
    [schema],
  );
  const byName = new Map<string, CatalogTable>();
  for (const r of rows) {
    let t = byName.get(r.relname);
    if (!t) {
      t = { schema, name: r.relname, oid: Number(r.oid), columns: [] };
      byName.set(r.relname, t);
    }
    t.columns.push({
      name: r.attname,
      type: r.type,
      generated: r.attgenerated !== "",
      identityAlways: r.attidentity === "a",
      notNull: r.attnotnull,
      hasDefault: r.atthasdef || r.attidentity !== "",
    });
  }
  return [...byName.values()];
}

/**
 * Orders tables so that a table comes after every table it references
 * (parents first). Restore inserts in this order and deletes in reverse.
 * References to tables outside the set, and self-references, are ignored.
 */
export async function orderByForeignKeys<
  T extends { oid: number; name: string; schema: string },
>(client: Queryable, tables: T[]): Promise<T[]> {
  if (tables.length === 0) return [];
  const oids = tables.map((t) => t.oid);
  const { rows } = await client.query<{ child: number; parent: number }>(
    `SELECT conrelid::int AS child, confrelid::int AS parent
       FROM pg_constraint
      WHERE contype = 'f' AND conrelid = ANY($1::oid[]) AND confrelid = ANY($1::oid[])
        AND conrelid <> confrelid`,
    [oids],
  );
  const parentsOf = new Map<number, Set<number>>();
  for (const r of rows) {
    const set = parentsOf.get(Number(r.child)) ?? new Set<number>();
    set.add(Number(r.parent));
    parentsOf.set(Number(r.child), set);
  }
  const sorted = [...tables].sort((a, b) =>
    `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`),
  );
  const done = new Set<number>();
  const out: T[] = [];
  let progressed = true;
  while (out.length < sorted.length && progressed) {
    progressed = false;
    for (const t of sorted) {
      if (done.has(t.oid)) continue;
      const parents = parentsOf.get(t.oid);
      if (!parents || [...parents].every((p) => done.has(p))) {
        out.push(t);
        done.add(t.oid);
        progressed = true;
      }
    }
  }
  // A reference cycle: keep the rest in name order (restore then relies on
  // the FK check of the whole transaction and rolls back if it fails).
  for (const t of sorted) if (!done.has(t.oid)) out.push(t);
  return out;
}

export interface PlannedTable extends CatalogTable {
  key: string;
  scope: TableScope;
}

/** Every table that holds this property's data, parents first. */
export async function planTables(
  client: Queryable,
  property: PropertyInfo,
): Promise<PlannedTable[]> {
  const planned: PlannedTable[] = [];
  if (property.tenantSchema) {
    for (const t of await listTables(client, property.tenantSchema)) {
      if (EXCLUDED_TABLES.has(t.name)) continue;
      planned.push({ ...t, key: `tenant.${t.name}`, scope: "tenant" });
    }
  }
  for (const t of await listTables(client, "public")) {
    if (t.name === "properties") {
      planned.push({ ...t, key: "public.properties", scope: "property-row" });
      continue;
    }
    if (EXCLUDED_TABLES.has(t.name)) continue;
    if (!t.columns.some((c) => c.name === "property_id")) continue;
    planned.push({
      ...t,
      key: `public.${t.name}`,
      scope: "public-by-property",
    });
  }
  return orderByForeignKeys(client, planned);
}

export function toBackupTable(t: PlannedTable): BackupTable {
  return {
    key: t.key,
    schema: t.schema,
    name: t.name,
    scope: t.scope,
    columns: t.columns.map((c) => ({ name: c.name, type: c.type })),
  };
}

/** WHERE clause that selects this property's rows of a planned table. */
export function scopeFilter(scope: TableScope): string {
  switch (scope) {
    case "tenant":
      return "TRUE";
    case "public-by-property":
      return "property_id = $1";
    case "property-row":
      return "id = $1";
  }
}
