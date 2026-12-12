/**
 * backupProperty — writes one property's data to a local backup file.
 *
 * Reads run in one REPEATABLE READ, READ ONLY transaction, so the file is a
 * consistent snapshot even while the app keeps writing. The file is written
 * to "<out>.partial" and renamed only once complete, so a crash never leaves
 * a file that looks like a finished backup.
 */
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { once } from "node:events";
import { createGzip } from "node:zlib";
import {
  BACKUP_FORMAT,
  FORMAT_VERSION,
  TableDigest,
  markers,
  type BackupHeader,
} from "./format.js";
import {
  getProperty,
  planTables,
  qualified,
  USERS_KEY,
  scopeFilter,
  toBackupTable,
  type Queryable,
} from "./catalog.js";
import { createEncryptStream } from "./crypto.js";

const FETCH_SIZE = 2000;

export interface BackupResult {
  file: string;
  propertyId: number;
  propertyName: string | null;
  tables: { key: string; rowCount: number }[];
  totalRows: number;
  /** user accounts included (System Super Admin accounts are never included) */
  userCount: number;
  encrypted: boolean;
}

export interface BackupOptions {
  /** encrypt the file with this passphrase (AES-256-GCM, scrypt key) */
  passphrase?: string;
  /**
   * Called as rows are written, with the rows written so far and the total.
   * The total is counted first in the same snapshot, so it is exact.
   */
  onProgress?: (rowsDone: number, rowsTotal: number) => void;
}

export async function backupProperty(
  client: Queryable,
  propertyId: number,
  outFile: string,
  options: BackupOptions = {},
): Promise<BackupResult> {
  const partial = `${outFile}.partial`;
  const gzip = createGzip();
  const file = createWriteStream(partial, { mode: 0o600 });
  const encrypt = options.passphrase
    ? await createEncryptStream(options.passphrase)
    : null;
  if (encrypt) gzip.pipe(encrypt).pipe(file);
  else gzip.pipe(file);
  const fileDone = once(file, "finish");

  const write = async (line: string) => {
    if (!gzip.write(`${line}\n`)) await once(gzip, "drain");
  };

  let began = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    began = true;
    await client.query("SET LOCAL statement_timeout = 0");

    const property = await getProperty(client, propertyId);
    if (!property) throw new Error(`No property with id ${propertyId}.`);
    const tables = await planTables(client, property);

    const meta = await client.query<{ db: string; version: string }>(
      "SELECT current_database() AS db, current_setting('server_version') AS version",
    );
    const header: BackupHeader = {
      kind: "header",
      format: BACKUP_FORMAT,
      formatVersion: FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      sourceDatabase: meta.rows[0]?.db ?? "",
      serverVersion: meta.rows[0]?.version ?? "",
      property: {
        id: property.id,
        name: property.name,
        schemaName: property.schemaName,
      },
      tables: tables.map(toBackupTable),
    };
    await write(JSON.stringify(header));

    const onProgress = options.onProgress;
    let rowsTotal = 0;
    if (onProgress) {
      for (const t of tables) {
        const filter = scopeFilter(t.scope);
        const params = filter.includes("$1") ? [property.id] : [];
        const { rows } = await client.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM ${qualified(t.schema, t.name)} t WHERE ${filter}`,
          params,
        );
        rowsTotal += Number(rows[0]?.n ?? 0);
      }
      onProgress(0, rowsTotal);
    }

    const summary: BackupResult["tables"] = [];
    let totalRows = 0;
    let rowsDone = 0;
    for (const t of tables) {
      await write(markers.tableStart(t.key));
      const digest = new TableDigest();
      const filter = scopeFilter(t.scope);
      const params = filter.includes("$1") ? [property.id] : [];
      // Row text comes straight from Postgres: no JS number ever touches it.
      await client.query(
        `DECLARE property_backup_cursor NO SCROLL CURSOR FOR
           SELECT to_jsonb(t)::text AS r FROM ${qualified(t.schema, t.name)} t WHERE ${filter}`,
        params,
      );
      for (;;) {
        const { rows } = await client.query<{ r: string }>(
          `FETCH ${FETCH_SIZE} FROM property_backup_cursor`,
        );
        for (const row of rows) {
          digest.add(row.r);
          await write(row.r);
        }
        rowsDone += rows.length;
        onProgress?.(Math.min(rowsDone, rowsTotal), rowsTotal);
        if (rows.length < FETCH_SIZE) break;
      }
      await client.query("CLOSE property_backup_cursor");
      await write(markers.tableEnd(t.key, digest.rowCount, digest.digest()));
      summary.push({ key: t.key, rowCount: digest.rowCount });
      totalRows += digest.rowCount;
    }
    await write(markers.end(tables.length, totalRows));
    await client.query("COMMIT");
    began = false;

    gzip.end();
    await fileDone;
    await rename(partial, outFile);
    return {
      file: outFile,
      propertyId: property.id,
      propertyName: property.name,
      tables: summary,
      totalRows,
      userCount: summary.find((t) => t.key === USERS_KEY)?.rowCount ?? 0,
      encrypted: Boolean(encrypt),
    };
  } catch (err) {
    if (began) await client.query("ROLLBACK").catch(() => {});
    gzip.destroy();
    encrypt?.destroy();
    file.destroy();
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }
}
