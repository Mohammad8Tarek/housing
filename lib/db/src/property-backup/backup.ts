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
  scopeFilter,
  toBackupTable,
  type Queryable,
} from "./catalog.js";

const FETCH_SIZE = 2000;

export interface BackupResult {
  file: string;
  propertyId: number;
  propertyName: string | null;
  tables: { key: string; rowCount: number }[];
  totalRows: number;
}

export async function backupProperty(
  client: Queryable,
  propertyId: number,
  outFile: string,
): Promise<BackupResult> {
  const partial = `${outFile}.partial`;
  const gzip = createGzip();
  const file = createWriteStream(partial, { mode: 0o600 });
  gzip.pipe(file);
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

    const summary: BackupResult["tables"] = [];
    let totalRows = 0;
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
    };
  } catch (err) {
    if (began) await client.query("ROLLBACK").catch(() => {});
    gzip.destroy();
    file.destroy();
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }
}
