/**
 * restoreProperty — puts one property's data back from a backup file.
 *
 * Safety:
 *  - The whole file is read and checked (format version, checksums, end
 *    marker, encryption tag) before the database is touched.
 *  - The backup must belong to the same property id, and (unless allowed)
 *    the same property name, so a file cannot overwrite another hotel.
 *  - Every table and column in the backup must exist in the database; a
 *    backup from a newer schema is refused instead of silently dropping data.
 *  - Everything runs in ONE transaction: any error rolls back and the
 *    property's current data stays exactly as it was. dryRun does the full
 *    restore, checks it, then rolls back.
 *  - Only this property's rows are replaced: its tenant schema tables, its
 *    rows (property_id = id) in shared public tables, and its own
 *    public.properties row (updated in place, never deleted, so ON DELETE
 *    CASCADE rules elsewhere never fire). Other properties are untouched.
 *  - Shared id sequences are only ever moved forward, never back.
 *
 * User accounts (format version 2) are shared by every property, so they are
 * never deleted or replaced wholesale. Instead:
 *  - Accounts in the backup are put back as they were (password hash, roles,
 *    permissions, status, profile fields). An account that no longer exists
 *    is created again with its old id, belonging to this property only.
 *  - Their membership of OTHER properties is kept: this property is added to
 *    their property list, nothing is removed from it, and their home
 *    property only changes when they have none.
 *  - System Super Admin accounts and the admin running the restore are never
 *    touched, even when the backup has a row for them.
 *  - Accounts that belong to this property now but are not in the backup
 *    lose this property; if it was their only property they are set to
 *    inactive (never deleted), so their history still points to them.
 *  - If a username in the backup is now used by a different account, the
 *    restore stops and changes nothing.
 *  - Their MFA, password history and signature rows are replaced with the
 *    backup's.
 * The caller should end the login sessions of the accounts listed in
 * `users.sessionUserIds` once the restore is committed.
 */
import {
  BackupFormatError,
  type BackupHeader,
  type BackupTable,
} from "./format.js";
import {
  EXCLUDED_TABLES,
  PROPERTY_USER_FILTER,
  SYSTEM_ROLES,
  USERS_KEY,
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
  /** needed when the file is encrypted */
  passphrase?: string;
  /** the account running the restore: never changed by it */
  actorUserId?: number | null;
  /**
   * Called as the restore reads the file, with the share done (0 to 1). The
   * file is read twice: once to check it, then to write it, so each pass is
   * half of the total.
   */
  onProgress?: (fraction: number) => void;
}

export interface UserRestoreSummary {
  /** accounts in the backup */
  inBackup: number;
  /** existing accounts put back as they were in the backup */
  updated: number;
  /** accounts created again because they no longer existed */
  created: number;
  /** accounts left alone: System Super Admin or the admin running the restore */
  skipped: number;
  /** accounts that lost this property because they are not in the backup */
  removedFromProperty: number;
  /** of those, accounts set to inactive because this was their only property */
  deactivated: number;
  /** accounts whose login sessions should be ended after the commit */
  sessionUserIds: number[];
}

export interface RestoreResult {
  dryRun: boolean;
  propertyId: number;
  backupCreatedAt: string;
  formatVersion: number;
  tables: { key: string; rowCount: number }[];
  totalRows: number;
  /** null for version 1 backups, which hold no accounts */
  users: UserRestoreSummary | null;
  warnings: string[];
}

interface Target {
  backup: BackupTable;
  table: CatalogTable;
  /** columns written on insert/update */
  columns: string[];
  /** temp table that holds staged rows (user scopes only) */
  stage?: string;
}

const USER_SCOPES = new Set(["property-users", "property-user-child"]);

export async function restoreProperty(
  client: Queryable,
  file: string,
  options: RestoreOptions,
): Promise<RestoreResult> {
  const readOpts = { passphrase: options.passphrase };
  const report = options.onProgress;
  const verified = await verifyBackup(file, {
    ...readOpts,
    onProgress: report
      ? (d, t) => report(t > 0 ? (d / t) * 0.5 : 0)
      : undefined,
  });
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

    // User rows are staged in temp tables first, then merged by the rules above.
    for (const t of targets) {
      if (!USER_SCOPES.has(t.backup.scope)) continue;
      t.stage = qi(`pb_stage_${t.table.name}`);
      await client.query(
        `CREATE TEMP TABLE ${t.stage} (LIKE ${qualified(t.table.schema, t.table.name)}) ON COMMIT DROP`,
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

    // Insert rows in file order (parents first, as written by backup). The
    // accounts are merged as soon as their section ends, before any later
    // table that references them.
    const byKey = new Map(targets.map((t) => [t.backup.key, t]));
    const usersTarget = byKey.get(USERS_KEY);
    let users: UserRestoreSummary | null = null;
    let restoredUserIds: number[] = [];
    for await (const ev of readBackup(file, {
      ...readOpts,
      onProgress: report
        ? (d, t) => report(0.5 + (t > 0 ? (d / t) * 0.5 : 0))
        : undefined,
    })) {
      if (ev.type === "rows") {
        const t = byKey.get(ev.table.key);
        if (t) await writeRows(client, t, ev.rows, property.id);
      } else if (
        ev.type === "table-end" &&
        ev.table.key === USERS_KEY &&
        usersTarget
      ) {
        const merged = await mergeUsers(
          client,
          usersTarget,
          property.id,
          options.actorUserId ?? null,
        );
        users = merged.summary;
        restoredUserIds = merged.restoredIds;
      }
    }
    for (const t of targets) {
      if (t.backup.scope === "property-user-child") {
        await mergeUserChild(client, t, restoredUserIds);
      }
    }

    for (const t of targets) {
      if (t.backup.scope !== "property-row")
        await bumpSequences(client, t.table);
    }

    // Final check: what the database now holds matches the backup.
    for (const t of targets) {
      if (
        t.backup.scope !== "tenant" &&
        t.backup.scope !== "public-by-property"
      )
        continue;
      const expected =
        verified.tables.find((x) => x.key === t.backup.key)?.rowCount ?? 0;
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
    if (usersTarget?.stage && restoredUserIds.length > 0) {
      const hasHash = usersTarget.columns.includes("password_hash");
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n
           FROM public.users u JOIN ${usersTarget.stage} s ON s.id = u.id
          WHERE u.id = ANY($1::int[])
            ${hasHash ? "AND u.password_hash IS NOT DISTINCT FROM s.password_hash" : ""}`,
        [restoredUserIds],
      );
      if (Number(rows[0]?.n) !== restoredUserIds.length) {
        throw new RestoreError("Account check failed after the restore.");
      }
    }

    await client.query(options.dryRun ? "ROLLBACK" : "COMMIT");
    began = false;
    return {
      dryRun: Boolean(options.dryRun),
      propertyId: property.id,
      backupCreatedAt: header.createdAt,
      formatVersion: header.formatVersion,
      tables: verified.tables,
      totalRows: verified.totalRows,
      users,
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
    const has = (col: string) => table.columns.some((c) => c.name === col);
    if (b.scope === "public-by-property" && !has("property_id")) {
      problems.push(
        `table ${b.key} has no property_id column in this database`,
      );
      continue;
    }
    if (
      b.scope === "property-users" &&
      !(
        b.name === "users" &&
        has("id") &&
        has("property_id") &&
        has("property_ids")
      )
    ) {
      problems.push(`table ${b.key} is not a users table this tool knows`);
      continue;
    }
    if (b.scope === "property-user-child" && !has("user_id")) {
      problems.push(`table ${b.key} has no user_id column in this database`);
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
  if (!header.tables.some((t) => t.scope === "property-users")) {
    warnings.push(
      "this backup holds no user accounts (older format): accounts were left as they are",
    );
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
  const into = t.stage ?? rel;
  const guard =
    t.backup.scope === "public-by-property" ? "WHERE r.property_id = $2" : "";
  const res = await client.query(
    `INSERT INTO ${into} (${cols}) ${t.stage ? "" : "OVERRIDING SYSTEM VALUE"}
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

/** SQL condition on `alias` that is true for System Super Admin accounts. */
function systemRoleSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM unnest(COALESCE(${alias}.roles, '{}'::text[])) AS r(role)
                   WHERE lower(r.role) IN (${SYSTEM_ROLES.map((r) => `'${r}'`).join(", ")}))`;
}

async function mergeUsers(
  client: Queryable,
  t: Target,
  propertyId: number,
  actorUserId: number | null,
): Promise<{ summary: UserRestoreSummary; restoredIds: number[] }> {
  const stage = t.stage!;
  const idsType =
    t.table.columns.find((c) => c.name === "property_ids")?.type ?? "text[]";
  const elem = idsType.startsWith("integer") ? "$1::int" : "($1::int)::text";
  const hasRoles = t.table.columns.some((c) => c.name === "roles");

  const { rows: staged } = await client.query<{ id: number }>(
    `SELECT id FROM ${stage}`,
  );
  const inBackup = staged.length;

  // 1. Accounts that are never changed: System Super Admins (now, or in the
  //    backup) and the admin running the restore.
  const { rows: skippedRows } = await client.query<{ id: number }>(
    `SELECT s.id FROM ${stage} s
       LEFT JOIN public.users u ON u.id = s.id
      WHERE s.id = $1::int
         ${hasRoles ? `OR ${systemRoleSql("s")} OR (u.id IS NOT NULL AND ${systemRoleSql("u")})` : ""}`,
    [actorUserId ?? -1],
  );
  const skipped = new Set(skippedRows.map((r) => r.id));
  await client.query(`DELETE FROM ${stage} WHERE id = ANY($1::int[])`, [
    [...skipped],
  ]);

  // 2. A username now used by a different account stops the whole restore.
  if (t.columns.includes("username")) {
    const { rows: clashes } = await client.query<{ username: string }>(
      `SELECT s.username FROM ${stage} s
         JOIN public.users u ON lower(u.username) = lower(s.username) AND u.id <> s.id
        ORDER BY 1 LIMIT 10`,
    );
    if (clashes.length > 0) {
      throw new RestoreError(
        `These usernames now belong to other accounts, so nothing was changed: ${clashes
          .map((c) => c.username)
          .join(", ")}`,
      );
    }
  }

  // 3. Whose sign-in changes (password, status, roles): end their sessions.
  const watched = ["password_hash", "status", "roles", "permissions"].filter(
    (c) => t.columns.includes(c),
  );
  const changedRows =
    watched.length > 0
      ? (
          await client.query<{ id: number }>(
            `SELECT s.id FROM ${stage} s JOIN public.users u ON u.id = s.id
              WHERE ${watched.map((c) => `u.${qi(c)} IS DISTINCT FROM s.${qi(c)}`).join(" OR ")}`,
          )
        ).rows
      : [];

  // 4. Existing accounts: back as in the backup, keeping other memberships.
  const own = new Set([
    "id",
    "property_id",
    "property_ids",
    "last_property_id",
  ]);
  const copyCols = t.columns.filter((c) => !own.has(c));
  const mergedIds = `(SELECT array_agg(DISTINCT e ORDER BY e)
                        FROM unnest(COALESCE(u.property_ids, '{}'::${idsType}) || ARRAY[${elem}]::${idsType}) AS e)`;
  const updated = await client.query(
    `UPDATE public.users u SET
       ${[
         ...copyCols.map((c) => `${qi(c)} = s.${qi(c)}`),
         `property_ids = ${mergedIds}`,
         "property_id = COALESCE(u.property_id, $1::int)",
       ].join(",\n       ")}
       FROM ${stage} s
      WHERE u.id = s.id`,
    [propertyId],
  );

  // 5. Accounts that no longer exist: created again with their old id.
  const hasLast = t.table.columns.some((c) => c.name === "last_property_id");
  const insertCols = [
    "id",
    ...copyCols,
    "property_id",
    "property_ids",
    ...(hasLast ? ["last_property_id"] : []),
  ];
  const insertVals = [
    "s.id",
    ...copyCols.map((c) => `s.${qi(c)}`),
    "$1::int",
    `ARRAY[${elem}]::${idsType}`,
    ...(hasLast ? ["$1::int"] : []),
  ];
  const created = await client.query(
    `INSERT INTO public.users (${insertCols.map(qi).join(", ")}) OVERRIDING SYSTEM VALUE
       SELECT ${insertVals.join(", ")} FROM ${stage} s
        WHERE NOT EXISTS (SELECT 1 FROM public.users x WHERE x.id = s.id)`,
    [propertyId],
  );

  // 6. Accounts of this property that are not in the backup lose it; with no
  //    property left they become inactive. Never deleted.
  const { rows: removed } = await client.query<{
    id: number;
    deactivated: boolean;
  }>(
    `WITH gone AS (
       SELECT u.id, u.status AS old_status,
              array_remove(COALESCE(u.property_ids, '{}'::${idsType}), ${elem}) AS ids
         FROM public.users u
        WHERE ${PROPERTY_USER_FILTER}
          AND NOT EXISTS (SELECT 1 FROM ${stage} s WHERE s.id = u.id)
          AND u.id <> ALL($2::int[])
          AND u.id IS DISTINCT FROM $3::int
     )
     UPDATE public.users u SET
       property_ids = g.ids,
       property_id = CASE WHEN u.property_id = $1::int
                          THEN (SELECT e::text::int FROM unnest(g.ids) AS e
                                 WHERE e::text ~ '^[0-9]+$' LIMIT 1)
                          ELSE u.property_id END,
       status = CASE WHEN COALESCE(cardinality(g.ids), 0) = 0
                      AND (u.property_id IS NULL OR u.property_id = $1::int)
                     THEN 'inactive' ELSE u.status END
       FROM gone g
      WHERE u.id = g.id
     RETURNING u.id,
               (u.status = 'inactive' AND g.old_status IS DISTINCT FROM 'inactive') AS deactivated`,
    [propertyId, [...skipped], actorUserId],
  );

  const restoredIds = staged.map((r) => r.id).filter((id) => !skipped.has(id));
  const sessionUserIds = [
    ...new Set([...changedRows.map((r) => r.id), ...removed.map((r) => r.id)]),
  ].sort((a, b) => a - b);
  return {
    restoredIds,
    summary: {
      inBackup,
      updated: updated.rowCount ?? 0,
      created: created.rowCount ?? 0,
      skipped: skipped.size,
      removedFromProperty: removed.length,
      deactivated: removed.filter((r) => r.deactivated).length,
      sessionUserIds,
    },
  };
}

/** Replaces the MFA / password history / signature rows of restored accounts. */
async function mergeUserChild(
  client: Queryable,
  t: Target,
  restoredIds: number[],
): Promise<void> {
  const rel = qualified(t.table.schema, t.table.name);
  await client.query(`DELETE FROM ${rel} WHERE user_id = ANY($1::int[])`, [
    restoredIds,
  ]);
  const cols = t.columns.map(qi).join(", ");
  await client.query(
    `INSERT INTO ${rel} (${cols}) OVERRIDING SYSTEM VALUE
       SELECT ${cols} FROM ${t.stage!} WHERE user_id = ANY($1::int[])`,
    [restoredIds],
  );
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
