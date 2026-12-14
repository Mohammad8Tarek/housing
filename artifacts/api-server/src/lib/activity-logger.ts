import { logger } from "./logger.js";
import { redactSensitive } from "./redact-sensitive.js";
import { db, activityLogsTable } from "@workspace/db";
import { auditQueue } from "@workspace/queue";
import type { Request } from "express";

export function getClientIp(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? "unknown";
}

/**
 * Marker placed on the Express request the first time any caller logs an
 * activity for it explicitly (a route self-log). The generic
 * auditLogMiddleware checks this flag and, when set, skips its own catch-all
 * auto-log so a single action is never written twice — once by the route with
 * a rich, accurate message and once by the generic middleware with a terse
 * "إضافة عنصر جديد في <module>". Routes consistently call logActivity BEFORE
 * sending their success response, and prepareLogRecord runs synchronously, so
 * the flag is always set before the middleware's res.json wrapper reads it.
 * See middlewares/audit-log.ts.
 */
export const AUDIT_SELF_LOGGED = "__sunriseAuditSelfLogged";

function markRequestSelfLogged(req?: Request): void {
  if (!req) return;
  try {
    (req as any)[AUDIT_SELF_LOGGED] = true;
  } catch {
    /* non-fatal: logging must never break the request */
  }
}

export interface ActivityLogOptions {
  req?: Request;
  propertyId?: number | null;
  username: string | any;
  userId?: number | null;
  userRole?: string | null;
  action: string;
  actionType?: string;
  module: string;
  severity?: string;
  entityType?: string;
  entityId?: number;
  details?: any;
  ipAddress?: string;
  sync?: boolean; // When true, await database write (e.g. critical security audit)
}

interface PreparedLogRecord {
  propertyId?: number;
  username: string;
  userId?: number;
  userRole?: string;
  action: string;
  actionType: string;
  module: string;
  severity: string;
  entityType?: string;
  entityId?: number;
  ipAddress: string;
  userAgent?: string;
  details?: string;
}

/**
 * Low-level worker that writes the prepared log record to the single master
 * audit trail: public.activity_logs. Each record carries its own property_id,
 * so every reader (the audit page, the dashboard, per-user permission history)
 * filters the one table by property_id instead of keeping a second copy in each
 * tenant schema. Writing once is what keeps a single event from appearing twice
 * — the old dual-write (public + tenant) stored and could surface every
 * property-scoped event twice.
 *
 * `_targetPropertyId` is retained for signature/queue compatibility; the
 * property is already embedded in logRecord.propertyId.
 */
async function writeLogToDb(
  logRecord: PreparedLogRecord,
  _targetPropertyId: number | null,
): Promise<void> {
  try {
    await db.insert(activityLogsTable).values(logRecord);
  } catch (pubErr) {
    logger.error(
      { err: pubErr },
      "[ActivityLogger] Failed to write to master activity log",
    );
  }
}

/**
 * Queue handler for the BullMQ auditQueue. Wired in the api-server bootstrap so
 * that when Redis is present, jobs enqueued by dispatchLogAsync are actually
 * persisted (without a handler the worker silently dropped every queued log).
 * Writes exactly once, same as the in-memory path.
 */
export async function processAuditJob(data: {
  logRecord: PreparedLogRecord;
  targetPropertyId: number | null;
}): Promise<void> {
  await writeLogToDb(data.logRecord, data.targetPropertyId);
}

/**
 * Extracts and prepares raw log record synchronously from express request context
 * so that request termination doesn't discard IP, headers, or body.
 */
function prepareLogRecord(opts: ActivityLogOptions): {
  logRecord: PreparedLogRecord;
  targetPropertyId: number | null;
} {
  const ip = opts.ipAddress ?? (opts.req ? getClientIp(opts.req) : "system");
  const ua = opts.req ? (opts.req.headers["user-agent"] ?? null) : null;

  // Normalize username in case an object was passed
  const username =
    typeof opts.username === "string"
      ? opts.username
      : (opts.username?.username ?? "system");

  // Convert details to string safely
  let detailsValue: string | null = null;
  if (opts.details) {
    if (typeof opts.details === "object") {
      try {
        // Secrets and personal identifiers never reach activity_logs.
        detailsValue = JSON.stringify(redactSensitive(opts.details, 0, 10));
      } catch {
        detailsValue = String(opts.details);
      }
    } else {
      detailsValue = String(opts.details);
    }
  }

  const targetPropertyId =
    typeof opts.propertyId === "number" && opts.propertyId > 0
      ? opts.propertyId
      : null;

  const logRecord: PreparedLogRecord = {
    propertyId: targetPropertyId ?? undefined,
    username,
    userId: opts.userId != null ? Number(opts.userId) : undefined,
    userRole: opts.userRole ?? undefined,
    action: opts.action,
    actionType: opts.actionType ?? "INFO",
    module: opts.module ?? "system",
    severity: opts.severity ?? "info",
    entityType: opts.entityType ?? undefined,
    entityId:
      opts.entityId != null &&
      opts.entityId <= 2147483647 &&
      opts.entityId >= -2147483648
        ? Number(opts.entityId)
        : undefined,
    ipAddress: ip,
    userAgent: ua ?? undefined,
    details: detailsValue ?? undefined,
  };

  return { logRecord, targetPropertyId };
}

/**
 * Dispatches log record to BullMQ (if Redis available) or In-Memory async microtask.
 * Never blocks the HTTP event loop.
 */
function dispatchLogAsync(
  logRecord: PreparedLogRecord,
  targetPropertyId: number | null,
): void {
  if (auditQueue) {
    auditQueue
      .add(
        "log",
        { logRecord, targetPropertyId },
        {
          removeOnComplete: 100,
          removeOnFail: 50,
          attempts: 2,
        },
      )
      .catch((err) => {
        // Fallback to in-memory write if BullMQ enqueue fails
        setImmediate(() => {
          writeLogToDb(logRecord, targetPropertyId).catch((e) =>
            logger.error({ err: e }, "[ActivityLogger] In-memory write error"),
          );
        });
      });
  } else {
    // In-memory non-blocking execution via setImmediate
    setImmediate(() => {
      writeLogToDb(logRecord, targetPropertyId).catch((err) =>
        logger.error({ err }, "[ActivityLogger] In-memory write error"),
      );
    });
  }
}

/**
 * queueActivity: Pure fire-and-forget void function.
 * Use when you want to explicitly declare non-blocking activity logging.
 */
export function queueActivity(opts: ActivityLogOptions): void {
  try {
    markRequestSelfLogged(opts.req);
    const { logRecord, targetPropertyId } = prepareLogRecord(opts);
    dispatchLogAsync(logRecord, targetPropertyId);
  } catch (err) {
    logger.error({ err }, "[ActivityLogger] queueActivity error");
  }
}

/**
 * logActivity: Main logging function.
 * By default, dispatches asynchronously to background worker so that
 * HTTP routes awaiting logActivity(...) complete immediately (0ms latency penalty).
 * Set `sync: true` in opts if synchronous persistence is strictly required.
 */
export async function logActivity(opts: ActivityLogOptions): Promise<void> {
  try {
    markRequestSelfLogged(opts.req);
    const { logRecord, targetPropertyId } = prepareLogRecord(opts);

    if (opts.sync) {
      await writeLogToDb(logRecord, targetPropertyId);
      return;
    }

    // Default: Dispatch asynchronously
    dispatchLogAsync(logRecord, targetPropertyId);
  } catch (err) {
    /* never crash system if logging fails */
    logger.error({ err }, "[ActivityLogger] Activity log failed");
  }
}
