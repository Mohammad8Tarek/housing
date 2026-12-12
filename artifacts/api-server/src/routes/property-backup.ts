/**
 * نسخة احتياطية واسترجاع لعقار واحد من جوه السيستم
 * In-app backup and restore of one property (Properties page, row action).
 *
 * System Super Admin only. The work itself is in @workspace/db/property-backup
 * (the same code as the `pnpm property-backup` command line tool); this file
 * only runs it as background jobs, so a long backup or restore never depends
 * on one HTTP request staying open through the proxy.
 *
 *   POST /api/properties/:id/backups              { passphrase }  -> 202 { jobId }
 *   POST /api/properties/:id/restore/upload       raw file body   -> { uploadId, size, encrypted }
 *   POST /api/properties/:id/restore/preview      { uploadId, passphrase } -> 202 { jobId }   (dry run)
 *   POST /api/properties/:id/restore              { uploadId, passphrase, confirmName } -> 202 { jobId }
 *   GET  /api/properties/:id/backup-jobs/:jobId          -> job state and result
 *   GET  /api/properties/:id/backup-jobs/:jobId/file     -> the backup file (backup job) or
 *                                                           the safety backup (restore job)
 *
 * Files are always encrypted with the admin's passphrase (AES-256-GCM). They
 * live only in a private temp folder on the server: backups until downloaded
 * plus an hour, uploads for an hour, safety backups for a day. A restart
 * removes them, which is why the browser downloads the safety backup itself
 * as soon as a restore finishes.
 */
import { Router, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { z } from "zod";
import { invalidateSchemaCache } from "@workspace/db";
import {
  BackupFormatError,
  BackupPassphraseError,
  RestoreError,
  backupProperty,
  checkPassphraseStrength,
  connect,
  defaultBackupFileName,
  detectBackupFile,
  readBackup,
  restoreProperty,
  verifyBackup,
  type RestoreResult,
} from "@workspace/db/property-backup";
import { requireSuperAdmin } from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import { IdParams } from "../validation/schemas.js";
import { logActivity } from "../lib/activity-logger.js";
import { logger } from "../lib/logger.js";
import { su } from "../lib/request-utils.js";
import { revokeUserSessions } from "../lib/session-revoke.js";
import { clearLockProviderCache } from "../lib/lock-provider.js";
import { invalidateServiceCatalogue } from "../lib/maintenance-services.js";
import { invalidateSettings } from "./settings.js";
import { invalidateLookupValues } from "./lookup_values.js";

const router: Router = Router();

const MB = 1024 * 1024;
export const MAX_UPLOAD_BYTES =
  Math.max(1, Number(process.env["PROPERTY_BACKUP_MAX_UPLOAD_MB"]) || 1024) *
  MB;
const UPLOAD_TTL_MS = 60 * 60_000;
const BACKUP_TTL_MS = 60 * 60_000;
const SAFETY_TTL_MS = 24 * 60 * 60_000;
const MAX_JOBS = 200;

const WORK_DIR = path.join(
  process.env["PROPERTY_BACKUP_WORK_DIR"] || os.tmpdir(),
  "sunrise-property-backups",
);

let workDirReady: Promise<void> | null = null;
function workDir(): Promise<void> {
  // Files left from before a restart have no job any more: remove them.
  workDirReady ??= rm(WORK_DIR, { recursive: true, force: true }).then(() =>
    mkdir(WORK_DIR, { recursive: true, mode: 0o700 }).then(() => undefined),
  );
  return workDirReady;
}

type JobKind = "backup" | "preview" | "restore";
type JobState = "running" | "done" | "failed";

interface Job {
  id: string;
  kind: JobKind;
  propertyId: number;
  userId: number;
  state: JobState;
  createdAt: number;
  finishedAt?: number;
  /** backup file (backup job) or safety backup (restore job) */
  file?: string;
  fileName?: string;
  result?: unknown;
  error?: { code: string; message: string };
  /** what the job is doing now and how far it is (0 to 1), for a progress bar */
  progress?: { phase: JobPhase; fraction: number };
}

/**
 * backup: reading the property's rows (counted first, so the share is exact)
 * check: reading the uploaded file twice for the dry run
 * verify / safety / restore: the three parts of a restore, in that order
 */
type JobPhase = "backup" | "check" | "verify" | "safety" | "restore";

function setProgress(j: Job, phase: JobPhase, fraction: number): void {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  j.progress = { phase, fraction: f };
}

const rowShare = (done: number, total: number): number =>
  total > 0 ? done / total : 1;

interface Upload {
  id: string;
  propertyId: number;
  userId: number;
  file: string;
  size: number;
  encrypted: boolean;
  createdAt: number;
}

const jobs = new Map<string, Job>();
const uploads = new Map<string, Upload>();
/** properties with a restore (or its preview) running */
const busy = new Set<number>();

function sweep(): void {
  const now = Date.now();
  for (const [id, u] of uploads) {
    if (now - u.createdAt > UPLOAD_TTL_MS) {
      uploads.delete(id);
      void rm(u.file, { force: true });
    }
  }
  for (const [id, j] of jobs) {
    if (j.state === "running") continue;
    const ttl = j.kind === "restore" ? SAFETY_TTL_MS : BACKUP_TTL_MS;
    if (now - (j.finishedAt ?? j.createdAt) > ttl) {
      jobs.delete(id);
      if (j.file) void rm(j.file, { force: true });
    }
  }
}
setInterval(sweep, 10 * 60_000).unref();

function databaseUrl(): string {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

function userIdOf(req: Request): number {
  return Number((req.session as any)?.userId) || 0;
}

const PassphraseBody = z.object({
  passphrase: z.string().min(1).max(1024),
});

const UploadRef = z.object({
  uploadId: z.string().uuid(),
  passphrase: z.string().min(1).max(1024),
});

const RestoreBody = UploadRef.extend({
  confirmName: z.string().min(1).max(500),
});

const JobParams = IdParams.and(
  z.object({ jobId: z.string().uuid() }).passthrough(),
);

/** Turns any error from the backup code into a code and a message for the UI. */
export function describeError(err: unknown): { code: string; message: string } {
  if (err instanceof BackupPassphraseError) {
    return {
      code:
        err.problem === "required" ? "PASSPHRASE_REQUIRED" : "WRONG_PASSPHRASE",
      message: err.message,
    };
  }
  if (err instanceof BackupFormatError) {
    return { code: "BAD_FILE", message: err.message };
  }
  if (err instanceof RestoreError) {
    return { code: "CANNOT_RESTORE", message: err.message };
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/lock timeout|canceling statement due to lock timeout/i.test(message)) {
    return {
      code: "BUSY",
      message:
        "The property's data is in use right now. Try again in a minute; nothing was changed.",
    };
  }
  return {
    code: "FAILED",
    message: "The operation failed; nothing was changed.",
  };
}

function startJob(
  job: Omit<Job, "id" | "state" | "createdAt">,
  work: (job: Job) => Promise<void>,
): Job {
  if (jobs.size >= MAX_JOBS) sweep();
  const full: Job = {
    ...job,
    id: randomUUID(),
    state: "running",
    createdAt: Date.now(),
  };
  jobs.set(full.id, full);
  void (async () => {
    try {
      await work(full);
      full.state = "done";
    } catch (err) {
      full.state = "failed";
      full.error = describeError(err);
      if (full.error.code === "FAILED") {
        logger.error(
          { err, kind: full.kind, propertyId: full.propertyId },
          "property backup job failed",
        );
      }
    } finally {
      full.finishedAt = Date.now();
    }
  })();
  return full;
}

async function propertyName(propertyId: number): Promise<string | null> {
  const client = await connect(databaseUrl());
  try {
    const { rows } = await client.query<{ name: string | null }>(
      "SELECT name FROM public.properties WHERE id = $1",
      [propertyId],
    );
    return rows.length === 0 ? null : (rows[0]!.name ?? "");
  } finally {
    await client.end();
  }
}

function summarize(r: RestoreResult) {
  return {
    backupCreatedAt: r.backupCreatedAt,
    formatVersion: r.formatVersion,
    tableCount: r.tables.length,
    totalRows: r.totalRows,
    tables: r.tables
      .filter((t) => t.rowCount > 0)
      .sort((a, b) => b.rowCount - a.rowCount),
    users: r.users
      ? {
          inBackup: r.users.inBackup,
          updated: r.users.updated,
          created: r.users.created,
          skipped: r.users.skipped,
          removedFromProperty: r.users.removedFromProperty,
          deactivated: r.users.deactivated,
          signedOut: r.users.sessionUserIds.length,
        }
      : null,
    warnings: r.warnings,
  };
}

function backupFileName(propertyId: number, suffix = ""): string {
  return defaultBackupFileName(propertyId, new Date()).replace(
    ".backup.gz",
    `${suffix}.backup.enc`,
  );
}

// ─── Backup ────────────────────────────────────────────────────────────────
router.post(
  "/properties/:id/backups",
  requireSuperAdmin(),
  validate({ params: IdParams, body: PassphraseBody }),
  async (req, res): Promise<void> => {
    const propertyId = Number(req.params["id"]);
    const { passphrase } = req.body as z.infer<typeof PassphraseBody>;
    const weak = checkPassphraseStrength(passphrase);
    if (weak) {
      res.status(400).json({ code: "WEAK_PASSPHRASE", error: weak });
      return;
    }
    const name = await propertyName(propertyId);
    if (name === null) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    await workDir();
    const fileName = backupFileName(propertyId);
    const file = path.join(WORK_DIR, `${randomUUID()}.backup.enc`);
    const s = su(req);
    const job = startJob(
      { kind: "backup", propertyId, userId: userIdOf(req), file, fileName },
      async (j) => {
        const client = await connect(databaseUrl());
        try {
          setProgress(j, "backup", 0);
          const r = await backupProperty(client, propertyId, file, {
            passphrase,
            onProgress: (d, t) => setProgress(j, "backup", rowShare(d, t)),
          });
          j.result = {
            fileName,
            tableCount: r.tables.length,
            totalRows: r.totalRows,
            userCount: r.userCount,
            size: (await stat(file)).size,
          };
          await logActivity({
            req,
            propertyId,
            username: s.username,
            userId: s.userId,
            userRole: s.userRole,
            action: `نسخة احتياطية للعقار: ${name} (${r.totalRows} سجل، ${r.userCount} مستخدم)`,
            actionType: "EXPORT",
            module: "properties",
            entityType: "property",
            entityId: propertyId,
            severity: "warning",
          });
        } finally {
          await client.end();
        }
      },
    );
    res.status(202).json({ jobId: job.id });
  },
);

// ─── Restore: upload the file ──────────────────────────────────────────────
router.post(
  "/properties/:id/restore/upload",
  requireSuperAdmin(),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = Number(req.params["id"]);
    if (!req.is("application/octet-stream")) {
      res.status(415).json({
        error: "Send the backup file as application/octet-stream",
      });
      return;
    }
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
      res.status(413).json({
        code: "TOO_LARGE",
        error: `The file is larger than ${MAX_UPLOAD_BYTES / MB} MB.`,
      });
      return;
    }
    await workDir();
    const userId = userIdOf(req);
    // One pending upload per admin and property.
    for (const [id, u] of uploads) {
      if (u.userId === userId && u.propertyId === propertyId) {
        uploads.delete(id);
        void rm(u.file, { force: true });
      }
    }
    const id = randomUUID();
    const file = path.join(WORK_DIR, `${id}.upload`);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) cb(new Error("TOO_LARGE"));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(req, limit, createWriteStream(file, { mode: 0o600 }));
    } catch (err) {
      await rm(file, { force: true });
      if (err instanceof Error && err.message === "TOO_LARGE") {
        res.status(413).json({
          code: "TOO_LARGE",
          error: `The file is larger than ${MAX_UPLOAD_BYTES / MB} MB.`,
        });
      } else {
        res.status(400).json({ error: "The upload did not finish." });
      }
      return;
    }
    const kind = await detectBackupFile(file);
    if (kind === "unknown") {
      await rm(file, { force: true });
      res.status(400).json({
        code: "BAD_FILE",
        error: "This is not a property backup file.",
      });
      return;
    }
    uploads.set(id, {
      id,
      propertyId,
      userId,
      file,
      size,
      encrypted: kind === "encrypted",
      createdAt: Date.now(),
    });
    res.json({ uploadId: id, size, encrypted: kind === "encrypted" });
  },
);

function findUpload(
  req: Request,
  res: Response,
  uploadId: string,
): Upload | null {
  const u = uploads.get(uploadId);
  if (
    !u ||
    u.propertyId !== Number(req.params["id"]) ||
    u.userId !== userIdOf(req)
  ) {
    res.status(404).json({
      code: "UPLOAD_EXPIRED",
      error: "The uploaded file is no longer here. Choose the file again.",
    });
    return null;
  }
  return u;
}

// ─── Restore: preview (full dry run, then roll back) ──────────────────────
router.post(
  "/properties/:id/restore/preview",
  requireSuperAdmin(),
  validate({ params: IdParams, body: UploadRef }),
  async (req, res): Promise<void> => {
    const propertyId = Number(req.params["id"]);
    const body = req.body as z.infer<typeof UploadRef>;
    const upload = findUpload(req, res, body.uploadId);
    if (!upload) return;
    if (busy.has(propertyId)) {
      res.status(409).json({
        code: "BUSY",
        error: "A restore of this property is already running.",
      });
      return;
    }
    const current = await propertyName(propertyId);
    if (current === null) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    busy.add(propertyId);
    const actor = userIdOf(req);
    const job = startJob(
      { kind: "preview", propertyId, userId: actor },
      async (j) => {
        const client = await connect(databaseUrl());
        try {
          setProgress(j, "check", 0);
          const r = await restoreProperty(client, upload.file, {
            propertyId,
            onProgress: (f) => setProgress(j, "check", f),
            dryRun: true,
            allowNameMismatch: true,
            passphrase: body.passphrase,
            actorUserId: actor,
          });
          const nameInBackup = await backupNameOf(upload.file, body.passphrase);
          j.result = {
            ...summarize(r),
            currentName: current,
            nameInBackup,
            encrypted: upload.encrypted,
          };
        } finally {
          busy.delete(propertyId);
          await client.end();
        }
      },
    );
    res.status(202).json({ jobId: job.id });
  },
);

async function backupNameOf(
  file: string,
  passphrase: string,
): Promise<string | null> {
  for await (const ev of readBackup(file, { passphrase })) {
    if (ev.type === "header") return ev.header.property.name;
    break;
  }
  return null;
}

// ─── Restore ───────────────────────────────────────────────────────────────
router.post(
  "/properties/:id/restore",
  requireSuperAdmin(),
  validate({ params: IdParams, body: RestoreBody }),
  async (req, res): Promise<void> => {
    const propertyId = Number(req.params["id"]);
    const body = req.body as z.infer<typeof RestoreBody>;
    const weak = checkPassphraseStrength(body.passphrase);
    if (weak) {
      res.status(400).json({ code: "WEAK_PASSPHRASE", error: weak });
      return;
    }
    const upload = findUpload(req, res, body.uploadId);
    if (!upload) return;
    const current = await propertyName(propertyId);
    if (current === null) {
      res.status(404).json({ error: "Property not found" });
      return;
    }
    if (body.confirmName.trim() !== current.trim()) {
      res.status(400).json({
        code: "CONFIRM_MISMATCH",
        error: "Type the property's name exactly as it is shown to confirm.",
      });
      return;
    }
    if (busy.has(propertyId)) {
      res.status(409).json({
        code: "BUSY",
        error: "A restore of this property is already running.",
      });
      return;
    }
    busy.add(propertyId);
    uploads.delete(upload.id);
    await workDir();
    const actor = userIdOf(req);
    const safetyFile = path.join(WORK_DIR, `${randomUUID()}.safety.enc`);
    const s = su(req);
    const job = startJob(
      {
        kind: "restore",
        propertyId,
        userId: actor,
        fileName: backupFileName(propertyId, "_before-restore"),
      },
      async (j) => {
        const client = await connect(databaseUrl());
        try {
          // Check the whole file and the passphrase before the safety copy.
          setProgress(j, "verify", 0);
          const checked = await verifyBackup(upload.file, {
            passphrase: body.passphrase,
            onProgress: (d, t) => setProgress(j, "verify", rowShare(d, t)),
          });
          if (checked.header.property.id !== propertyId) {
            throw new RestoreError(
              `This backup is for property ${checked.header.property.id}, not property ${propertyId}.`,
            );
          }
          // Safety copy of the data as it is now, locked with the same passphrase.
          setProgress(j, "safety", 0);
          await backupProperty(client, propertyId, safetyFile, {
            passphrase: body.passphrase,
            onProgress: (d, t) => setProgress(j, "safety", rowShare(d, t)),
          });
          j.file = safetyFile;
          setProgress(j, "restore", 0);
          const r = await restoreProperty(client, upload.file, {
            propertyId,
            onProgress: (f) => setProgress(j, "restore", f),
            allowNameMismatch: true,
            passphrase: body.passphrase,
            actorUserId: actor,
          });
          let signedOut = 0;
          for (const uid of r.users?.sessionUserIds ?? []) {
            if (uid === actor) continue;
            signedOut += await revokeUserSessions(req, uid).catch(() => 0);
          }
          invalidateSchemaCache(propertyId);
          invalidateSettings(propertyId);
          invalidateLookupValues(propertyId);
          clearLockProviderCache(propertyId);
          invalidateServiceCatalogue(propertyId);
          j.result = { ...summarize(r), sessionsEnded: signedOut };
          await logActivity({
            req,
            propertyId,
            username: s.username,
            userId: s.userId,
            userRole: s.userRole,
            action: `استرجاع العقار ${current} من نسخة ${r.backupCreatedAt} (${r.totalRows} سجل)`,
            actionType: "IMPORT",
            module: "properties",
            entityType: "property",
            entityId: propertyId,
            severity: "critical",
            details: summarize(r).users ?? undefined,
            sync: true,
          });
        } finally {
          busy.delete(propertyId);
          await client.end();
          await rm(upload.file, { force: true });
        }
      },
    );
    res.status(202).json({ jobId: job.id });
  },
);

// ─── Job state and files ───────────────────────────────────────────────────
function findJob(req: Request, res: Response): Job | null {
  const j = jobs.get(String(req.params["jobId"]));
  if (
    !j ||
    j.propertyId !== Number(req.params["id"]) ||
    j.userId !== userIdOf(req)
  ) {
    res.status(404).json({ error: "Job not found" });
    return null;
  }
  return j;
}

router.get(
  "/properties/:id/backup-jobs/:jobId",
  requireSuperAdmin(),
  validate({ params: JobParams }),
  (req, res): void => {
    const j = findJob(req, res);
    if (!j) return;
    res.json({
      jobId: j.id,
      kind: j.kind,
      state: j.state,
      result: j.result ?? null,
      error: j.error ?? null,
      fileReady: Boolean(j.file) && j.state === "done",
      fileName: j.fileName ?? null,
      progress: j.progress ?? null,
    });
  },
);

router.get(
  "/properties/:id/backup-jobs/:jobId/file",
  requireSuperAdmin(),
  validate({ params: JobParams }),
  async (req, res): Promise<void> => {
    const j = findJob(req, res);
    if (!j) return;
    if (!j.file || j.state !== "done") {
      res.status(404).json({ error: "No file for this job" });
      return;
    }
    const size = await stat(j.file)
      .then((st) => st.size)
      .catch(() => -1);
    if (size < 0) {
      res.status(410).json({ error: "The file is no longer on the server" });
      return;
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", String(size));
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${j.fileName ?? "property.backup.enc"}"`,
    );
    await pipeline(createReadStream(j.file), res).catch(() => {});
  },
);

export default router;
