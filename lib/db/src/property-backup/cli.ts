/**
 * نسخ احتياطي واستعادة لعقار واحد على جهازك
 * Per-property backup and restore to a local file.
 *
 *   pnpm property-backup backup  --property 3 [--out backups/] [--url URL]
 *   pnpm property-backup verify  --file backups/property-3_....backup.gz
 *   pnpm property-backup restore --property 3 --file <backup> --dry-run [--url URL]
 *   pnpm property-backup restore --property 3 --file <backup> --confirm <database name> [--url URL]
 *
 * --url defaults to $DATABASE_URL. Relative paths are relative to the folder
 * you ran the command from. Backups hold real resident and employee data:
 * keep them on your machine (backups/ is git-ignored), never in git.
 *
 * restore takes a safety backup of the property's current data first (next
 * to the file you restore from) unless --no-safety-backup is given.
 *
 * Encryption: set PROPERTY_BACKUP_PASSPHRASE in the environment (never on the
 * command line, where other users can see it). `backup --encrypt` then
 * writes an encrypted .backup.enc file; verify and restore read encrypted
 * files with the same variable, and the safety backup of an encrypted
 * restore is encrypted with it too. Files made by the in-app button are
 * always encrypted.
 */
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { backupProperty } from "./backup.js";
import { connect } from "./connect.js";
import { defaultBackupFileName } from "./format.js";
import { verifyBackup } from "./reader.js";
import { checkPassphraseStrength, detectBackupFile } from "./crypto.js";
import { restoreProperty } from "./restore.js";

type Args = Record<string, string | boolean>;

function parseArgs(argv: string[]): {
  command: string | undefined;
  args: Args;
} {
  const [command, ...rest] = argv.filter((a) => a !== "--");
  const args: Args = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) throw new UsageError(`unexpected argument: ${a}`);
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      i++;
    }
  }
  return { command, args };
}

class UsageError extends Error {}

const baseDir = process.env["INIT_CWD"] || process.cwd();
const resolvePath = (p: string) => path.resolve(baseDir, p);

function str(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === true) throw new UsageError(`--${key} needs a value`);
  return v === false ? undefined : v;
}

function propertyId(args: Args): number {
  const raw = str(args, "property");
  if (!raw || !/^[0-9]+$/.test(raw) || Number(raw) <= 0) {
    throw new UsageError("--property must be a numeric property id");
  }
  return Number(raw);
}

function dbUrl(args: Args): string {
  const url = str(args, "url") ?? process.env["DATABASE_URL"];
  if (!url) throw new UsageError("give --url or set DATABASE_URL");
  return url;
}

function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
}

async function outputFile(
  out: string | undefined,
  id: number,
): Promise<string> {
  const name = defaultBackupFileName(id, new Date());
  if (!out) {
    const dir = resolvePath("backups");
    await mkdir(dir, { recursive: true });
    return path.join(dir, name);
  }
  const target = resolvePath(out);
  const isDir =
    out.endsWith("/") ||
    out.endsWith(path.sep) ||
    (await stat(target)
      .then((s) => s.isDirectory())
      .catch(() => false));
  if (isDir) {
    await mkdir(target, { recursive: true });
    return path.join(target, name);
  }
  await mkdir(path.dirname(target), { recursive: true });
  return target;
}

function printTables(tables: { key: string; rowCount: number }[]): void {
  for (const t of tables)
    if (t.rowCount > 0) console.log(`  ${t.key}: ${t.rowCount}`);
  const empty = tables.filter((t) => t.rowCount === 0).length;
  if (empty > 0) console.log(`  (${empty} empty tables)`);
}

function passphraseFromEnv(): string | undefined {
  const p = process.env["PROPERTY_BACKUP_PASSPHRASE"];
  return p ? p : undefined;
}

function printUsers(r: Awaited<ReturnType<typeof restoreProperty>>): void {
  const u = r.users;
  if (!u) return;
  console.log(
    `Accounts: ${u.inBackup} in the backup, ${u.updated} put back, ${u.created} created again, ${u.skipped} left alone (System Super Admin), ${u.removedFromProperty} removed from this property (${u.deactivated} of them set to inactive)`,
  );
}

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2));

  if (command === "backup") {
    const id = propertyId(args);
    let passphrase: string | undefined;
    if (args["encrypt"] === true) {
      passphrase = passphraseFromEnv();
      if (!passphrase) {
        throw new UsageError(
          "--encrypt needs the passphrase in PROPERTY_BACKUP_PASSPHRASE",
        );
      }
      const weak = checkPassphraseStrength(passphrase);
      if (weak) throw new UsageError(weak);
    }
    let file = await outputFile(str(args, "out"), id);
    if (passphrase) file = file.replace(/\.backup\.gz$/, ".backup.enc");
    const client = await connect(dbUrl(args));
    try {
      const r = await backupProperty(client, id, file, { passphrase });
      console.log(
        `Backup of property ${r.propertyId} (${r.propertyName ?? "no name"}): ${r.totalRows} rows in ${r.tables.length} tables`,
      );
      printTables(r.tables);
      console.log(`Saved to ${r.file}`);
    } finally {
      await client.end();
    }
    return;
  }

  if (command === "verify") {
    const file = str(args, "file");
    if (!file) throw new UsageError("--file is required");
    const r = await verifyBackup(resolvePath(file), {
      passphrase: passphraseFromEnv(),
    });
    console.log(
      `OK: property ${r.header.property.id} (${r.header.property.name ?? "no name"}), made ${r.header.createdAt}, ${r.totalRows} rows in ${r.tables.length} tables, format v${r.header.formatVersion}`,
    );
    printTables(r.tables);
    return;
  }

  if (command === "restore") {
    const id = propertyId(args);
    const fileArg = str(args, "file");
    if (!fileArg) throw new UsageError("--file is required");
    const file = resolvePath(fileArg);
    if (
      !(await stat(file)
        .then((s) => s.isFile())
        .catch(() => false))
    ) {
      throw new UsageError(`backup file not found: ${file}`);
    }
    const url = dbUrl(args);
    const dryRun = args["dry-run"] === true;
    const dbname = databaseName(url);
    if (!dryRun) {
      const confirm = str(args, "confirm");
      if (!confirm) {
        throw new UsageError(
          `restore replaces property ${id}'s data. Try --dry-run first, then re-run with --confirm ${dbname || "<database name>"}`,
        );
      }
      if (confirm !== dbname) {
        throw new UsageError(
          `--confirm (${confirm}) does not match the target database (${dbname})`,
        );
      }
    }
    // Check the file before anything else, so a bad file costs nothing.
    const passphrase = passphraseFromEnv();
    const encrypted = (await detectBackupFile(file)) === "encrypted";
    const checked = await verifyBackup(file, { passphrase });
    if (checked.header.property.id !== id) {
      throw new UsageError(
        `this backup is for property ${checked.header.property.id}, not ${id}`,
      );
    }
    const client = await connect(url);
    try {
      if (!dryRun && args["no-safety-backup"] !== true) {
        const safety = path.join(
          path.dirname(file),
          defaultBackupFileName(id, new Date()).replace(
            ".backup.gz",
            encrypted
              ? "_before-restore.backup.enc"
              : "_before-restore.backup.gz",
          ),
        );
        const s = await backupProperty(client, id, safety, {
          passphrase: encrypted ? passphrase : undefined,
        });
        console.log(
          `Safety backup of the current data: ${s.file} (${s.totalRows} rows)`,
        );
      }
      const r = await restoreProperty(client, file, {
        propertyId: id,
        dryRun,
        allowNameMismatch: args["allow-name-mismatch"] === true,
        passphrase,
      });
      for (const w of r.warnings) console.warn(`warning: ${w}`);
      console.log(
        dryRun
          ? `Dry run OK: property ${id} can be restored from ${r.backupCreatedAt} (${r.totalRows} rows). Nothing was changed.`
          : `Restored property ${id} from the backup made ${r.backupCreatedAt}: ${r.totalRows} rows.`,
      );
      printTables(r.tables);
      printUsers(r);
      if (!dryRun) {
        console.log(
          "Restart the API server (or wait for its caches to expire) so it shows the restored data.",
        );
      }
    } finally {
      await client.end();
    }
    return;
  }

  throw new UsageError(
    "usage: property-backup <backup|verify|restore> [options] (see the top of lib/db/src/property-backup/cli.ts)",
  );
}

main().catch((err: unknown) => {
  if (err instanceof UsageError) {
    console.error(`property-backup: ${err.message}`);
    process.exit(2);
  }
  console.error(
    `property-backup: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
