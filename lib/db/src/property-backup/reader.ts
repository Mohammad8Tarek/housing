/**
 * Streaming reader for a property backup file. It checks the structure as it
 * goes (section order, row counts, per-table SHA-256, final end marker) and
 * throws BackupFormatError on the first problem, so a truncated, edited or
 * corrupted file is never mistaken for a good one.
 */
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import {
  BackupFormatError,
  TableDigest,
  classifyLine,
  parseHeader,
  type BackupHeader,
  type BackupTable,
} from "./format.js";
import { openBackupStream } from "./crypto.js";

export type BackupEvent =
  | { type: "header"; header: BackupHeader }
  | { type: "rows"; table: BackupTable; rows: string[] }
  | { type: "table-end"; table: BackupTable; rowCount: number }
  | { type: "end"; totalRows: number };

const BATCH_ROWS = 500;
const BATCH_CHARS = 4 * 1024 * 1024;

export interface ReadOptions {
  /** needed when the file is encrypted */
  passphrase?: string;
  /**
   * Called as the file is read, with the bytes read so far and the file's
   * size, so a caller can show real progress.
   */
  onProgress?: (bytesRead: number, fileSize: number) => void;
}

export async function* readBackup(
  file: string,
  options: ReadOptions = {},
): AsyncGenerator<BackupEvent> {
  const onProgress = options.onProgress;
  const fileSize = onProgress ? (await stat(file)).size : 0;
  const { stream: input } = await openBackupStream(file, options.passphrase);
  const gunzip = createGunzip();
  input.on("error", (e) => gunzip.destroy(e));
  const lines = createInterface({
    input: input.pipe(gunzip),
    crlfDelay: Infinity,
  })[Symbol.asyncIterator]();
  if (onProgress) {
    // Counted after the pipe is set up, so no chunk is missed. An encrypted
    // file has a short header and tag around the data, so the count stops a
    // little short of the size; the end marker reports the full size.
    let read = 0;
    input.on("data", (chunk: Buffer) => {
      read += chunk.length;
      onProgress(Math.min(read, fileSize), fileSize);
    });
  }

  const next = async (): Promise<string | undefined> => {
    try {
      const r = await lines.next();
      return r.done ? undefined : r.value;
    } catch (err) {
      if (err instanceof BackupFormatError) throw err;
      throw new BackupFormatError(
        `Backup file is damaged or not gzip: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  try {
    const header = parseHeader(await next());
    yield { type: "header", header };

    let totalRows = 0;
    for (const table of header.tables) {
      const start = await next();
      if (start === undefined) {
        throw new BackupFormatError(
          `Backup file ends before table ${table.key} (file is truncated).`,
        );
      }
      const s = classifyLine(start);
      if (s.kind !== "table" || s.key !== table.key) {
        throw new BackupFormatError(
          `Expected the start of table ${table.key} in the backup file.`,
        );
      }
      const digest = new TableDigest();
      let batch: string[] = [];
      let chars = 0;
      for (;;) {
        const line = await next();
        if (line === undefined) {
          throw new BackupFormatError(
            `Backup file ends inside table ${table.key} (file is truncated).`,
          );
        }
        const l = classifyLine(line);
        if (l.kind === "row") {
          digest.add(l.text);
          batch.push(l.text);
          chars += l.text.length;
          if (batch.length >= BATCH_ROWS || chars >= BATCH_CHARS) {
            yield { type: "rows", table, rows: batch };
            batch = [];
            chars = 0;
          }
          continue;
        }
        if (l.kind !== "table-end" || l.key !== table.key) {
          throw new BackupFormatError(
            `Unexpected marker inside table ${table.key}.`,
          );
        }
        if (l.rowCount !== digest.rowCount || l.sha256 !== digest.digest()) {
          throw new BackupFormatError(
            `Checksum mismatch in table ${table.key}: the backup file was changed or damaged.`,
          );
        }
        if (batch.length > 0) yield { type: "rows", table, rows: batch };
        yield { type: "table-end", table, rowCount: digest.rowCount };
        totalRows += digest.rowCount;
        break;
      }
    }

    const endLine = await next();
    const end = endLine === undefined ? undefined : classifyLine(endLine);
    if (!end || end.kind !== "end") {
      throw new BackupFormatError(
        "Backup file has no end marker (file is truncated).",
      );
    }
    if (
      end.tableCount !== header.tables.length ||
      end.totalRows !== totalRows
    ) {
      throw new BackupFormatError(
        "Backup end marker does not match its content.",
      );
    }
    if ((await next()) !== undefined) {
      throw new BackupFormatError("Backup file has data after its end marker.");
    }
    if (onProgress) onProgress(fileSize, fileSize);
    yield { type: "end", totalRows };
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

export interface VerifyResult {
  header: BackupHeader;
  tables: { key: string; rowCount: number }[];
  totalRows: number;
}

/** Reads a whole backup file and checks it, without touching any database. */
export async function verifyBackup(
  file: string,
  options: ReadOptions = {},
): Promise<VerifyResult> {
  let header: BackupHeader | undefined;
  const tables: VerifyResult["tables"] = [];
  let totalRows = 0;
  for await (const ev of readBackup(file, options)) {
    if (ev.type === "header") header = ev.header;
    else if (ev.type === "table-end")
      tables.push({ key: ev.table.key, rowCount: ev.rowCount });
    else if (ev.type === "end") totalRows = ev.totalRows;
  }
  if (!header) throw new BackupFormatError("Backup file is empty.");
  return { header, tables, totalRows };
}
