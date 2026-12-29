import type { Request, Response, NextFunction } from "express";
import { logActivity, AUDIT_SELF_LOGGED } from "../lib/activity-logger.js";
import { redactSensitive, redactUrlQuery } from "../lib/redact-sensitive.js";

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

const SKIP_PATTERNS = [
  /^\/api\/activity-logs/,
  /^\/api\/notifications/,
  /^\/api\/health/,
  /^\/api\/portal-reports/,
  /^\/api\/portal-categories/,
  // auth routes log their own rich, security-focused events (LOGIN, LOGOUT,
  // LOGIN_FAILED, ACCOUNT_LOCKED, PASSWORD_CHANGED, 2FA…) in routes/auth.ts.
  // Without this, every successful auth POST was ALSO auto-logged here as a
  // generic "إضافة عنصر جديد في auth", so each login produced two rows.
  /^\/api\/auth(\/|$)/,
  // The HR Link bridge's answers hold employee records; what is saved from
  // them is logged by POST /hr-link/apply.
  /^\/api\/hr-link\/bridge\//,
];

// POST endpoints that only READ data (report queries, previews, look-ups,
// typing indicators). They change nothing, so they are not audit events: the
// generic POST -> "CREATE" mapping below logged each one as "إضافة عنصر جديد في
// system" together with the whole response (e.g. every guest name, room and
// date of a custom report), and one run of the Reports Center wrote ~680 rows
// in a few seconds. Each pattern stops at the endpoint name, so a real write
// under a similar prefix is still logged.
const END = "(?:[/?#]|$)";
export const READ_ONLY_POST_PATTERNS: RegExp[] = [
  // Reports Center custom report engine (routes/reports/custom.ts).
  new RegExp(`^/api/reports/custom/query${END}`),
  // WhatsApp broadcast recipient preview (routes/whatsapp.ts); /broadcast/send
  // stays logged.
  new RegExp(`^/api/whatsapp/broadcast/preview${END}`),
  // Gate QR / employee-code check (routes/gate.ts). Movements are recorded by
  // POST /gate/log, which stays logged.
  new RegExp(`^/api/gate/verify${END}`),
  // Chat "is typing" indicator (routes/portal-chat.ts).
  new RegExp(`^/api/portal-chat/conversations/\\d+/typing${END}`),
  // Reads the card on the lock encoder; no database change (routes/smart-lock.ts).
  new RegExp(`^/api/encoder/read-card${END}`),
  // Asks the HR system for employees; saving them (/hr-link/apply) stays logged.
  new RegExp(`^/api/hr-link/read${END}`),
];

/**
 * True when the generic audit middleware must not write a row for this
 * request: non-mutating methods, globally skipped routes, and read-only POSTs.
 * `url` is the full original URL (with the "/api" prefix).
 */
export function shouldSkipAuditLog(method: string, url: string): boolean {
  if (!MUTATING.has(method)) return true;
  if (SKIP_PATTERNS.some((p) => p.test(url))) return true;
  if (method === "POST" && READ_ONLY_POST_PATTERNS.some((p) => p.test(url)))
    return true;
  return false;
}

// The audit row keeps the response only when it is small (the created/updated
// record). A large or list response (bulk results, report rows, exports) is
// replaced by a short summary so the log never holds a copy of whole datasets.
export const MAX_AUDIT_RESPONSE_CHARS = 4000;

export function compactResponsePayload(body: unknown): unknown {
  let size: number;
  try {
    size = JSON.stringify(body)?.length ?? 0;
  } catch {
    return { omitted: true, reason: "unserializable" };
  }
  if (size <= MAX_AUDIT_RESPONSE_CHARS) return body;
  const summary: Record<string, unknown> = {
    omitted: true,
    reason: "too_large",
    sizeChars: size,
  };
  if (Array.isArray(body)) {
    summary.itemCount = body.length;
  } else if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (obj.id != null && typeof obj.id !== "object") summary.id = obj.id;
    if (typeof obj.success === "boolean") summary.success = obj.success;
    summary.keys = Object.keys(obj).slice(0, 30);
  }
  return summary;
}

// Recursive, case-insensitive pattern redaction (smtpPass, otp, pin,
// nationalId, apiKey, ...) — see lib/redact-sensitive.ts.
const sanitize = (obj: unknown): any => redactSensitive(obj);

function extractPropertyId(req: Request, resBody: any): number | null {
  const candidates = [
    req.query?.propertyId,
    req.headers["x-property-id"],
    (req as any).authUser?.propertyId,
    (req as any).authUser?.lastPropertyId,
    (req.session as any)?.propertyId,
    resBody?.propertyId,
    req.body?.propertyId,
  ];
  for (const c of candidates) {
    if (c === "all" || c === -1 || c === "-1") return null;
    const num = Number(c);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

function inferModule(path: string): string {
  const p = path.toLowerCase();
  if (p.includes("assignments") || p.includes("in-house"))
    return "accommodation";
  if (p.includes("reservations")) return "reservations";
  if (p.includes("hostings") || p.includes("hosting-requests"))
    return "accommodation";
  if (p.includes("profiles") || p.includes("employees")) return "profiles";
  if (p.includes("rooms")) return "housing";
  if (p.includes("buildings")) return "housing";
  if (p.includes("floors")) return "housing";
  if (p.includes("housekeeping")) return "housekeeping";
  if (p.includes("maintenance")) return "maintenance";
  if (p.includes("workers")) return "workers";
  if (p.includes("users")) return "users";
  if (p.includes("settings") || p.includes("lookup-values")) return "settings";
  if (p.includes("properties")) return "properties";
  if (p.includes("documents")) return "documents";
  if (p.includes("evaluations")) return "evaluations";
  if (p.includes("surveys")) return "evaluations";
  if (
    p.includes("smart-locks") ||
    p.includes("keys") ||
    p.includes("room-keys")
  )
    return "smart_locks";
  if (p.includes("auth")) return "auth";
  if (p.includes("hr-sync") || p.includes("hr-link")) return "hr_sync";
  if (p.includes("inventory")) return "inventory";
  if (p.includes("whatsapp")) return "whatsapp";
  if (p.includes("activities")) return "activities";
  if (p.includes("portal-notifications") || p.includes("push-notifications"))
    return "portal_notifications";
  return "system";
}

function analyzeMutation(
  method: string,
  path: string,
  reqBody: any,
  resBody: any,
  params: any,
): {
  action: string;
  actionType: string;
  module: string;
  entityType?: string;
  entityId?: number;
  summary: string;
} {
  const module = inferModule(path);
  const p = path.toLowerCase();
  const idFromUrl =
    Number(params?.id || p.match(/\/(\d+)(?:\/|$)/)?.[1]) || undefined;
  const entityId = resBody?.id ? Number(resBody.id) : idFromUrl;

  let actionType = "UPDATE";
  let action = `${method} ${module}`;
  let summary = "";
  let entityType = module.replace(/s$/, "");

  // Specific Actions
  const roomNum =
    resBody?.roomNumber ||
    resBody?.room?.roomNumber ||
    resBody?.newRoom?.roomNumber ||
    reqBody?.roomNumber ||
    reqBody?.toRoomNumber ||
    params?.roomNumber ||
    "";
  const roomDisplay = roomNum
    ? `الغرفة رقم ${roomNum}`
    : entityId
      ? `الغرفة #${entityId}`
      : "الغرفة";

  if (method === "POST" && /^\/api\/jobs\/export(?:[/?#]|$)/.test(p)) {
    // Queues a report export: it reads data, it does not create a record.
    actionType = "EXPORT";
    entityType = "report";
    const reportType = String(reqBody?.reportType || "").slice(0, 60);
    const format = String(reqBody?.format || "").slice(0, 10);
    action = `تصدير تقرير${reportType ? `: ${reportType}` : ""}${format ? ` (${format})` : ""}`;
    summary = `تم طلب تصدير تقرير${reportType ? ` ${reportType}` : ""}${format ? ` بصيغة ${format}` : ""}`;
  } else if (p.includes("/checkout")) {
    actionType = "CHECKOUT";
    entityType = "assignment";
    action = `تسجيل مغادرة من ${roomDisplay} للمقيم #${entityId || ""}`;
    summary = `تم إنهاء التسكين وتسجيل مغادرة للمقيم #${entityId || ""} من ${roomDisplay}`;
  } else if (p.includes("/checkin")) {
    actionType = "CHECKIN";
    entityType = "reservation";
    action = `تسجيل وصول وتسكين (Check-in) في ${roomDisplay} للحجز #${entityId || ""}`;
    summary = `تم تحويل الحجز #${entityId || ""} إلى تسكين نشط في ${roomDisplay}`;
  } else if (p.includes("/transfer") || p.includes("/move")) {
    actionType = "TRANSFER";
    entityType = "assignment";
    const toRoom = reqBody?.toRoomNumber || resBody?.newRoom?.roomNumber || "";
    const fromRoom =
      reqBody?.fromRoomNumber || resBody?.oldRoom?.roomNumber || "";
    action = `نقل غرفة (Room Transfer)${fromRoom ? ` من الغرفة ${fromRoom}` : ""}${toRoom ? ` إلى الغرفة ${toRoom}` : ""} للتسكين #${entityId || ""}`;
    summary = `تم نقل المقيم للتسكين #${entityId || ""}${fromRoom ? ` من الغرفة ${fromRoom}` : ""}${toRoom ? ` إلى الغرفة ${toRoom}` : ""}`;
  } else if (p.includes("/issue") || p.includes("/keys")) {
    actionType = "ISSUE_KEY";
    entityType = "room_key";
    action = `إصدار كرت/مفتاح لـ ${roomDisplay}`;
    summary = `تم إصدار كرت/مفتاح جديد لـ ${roomDisplay}`;
  } else if (p.includes("/revoke")) {
    actionType = "REVOKE_KEY";
    entityType = "room_key";
    action = `إلغاء كرت/مفتاح لـ ${roomDisplay}`;
    summary = `تم إلغاء صلاحية الكرت #${entityId || ""} الخاص بـ ${roomDisplay}`;
  } else if (p.includes("/approve")) {
    actionType = "APPROVE";
    action = `اعتماد طلب في ${module} #${entityId || ""}`;
    summary = `تم اعتماد الطلب #${entityId || ""}`;
  } else if (method === "DELETE") {
    actionType = "DELETE";
    if (module === "housing" && (p.includes("room") || p.includes("rooms"))) {
      entityType = "room";
      action = `حذف ${roomDisplay}`;
      summary = `تم حذف ${roomDisplay} نهائياً`;
    } else {
      action = `حذف عنصر من ${module} #${entityId || ""}`;
      summary = `تم حذف السجل #${entityId || ""} من موديول ${module}`;
    }
  } else if (method === "POST") {
    actionType = "CREATE";
    if (module === "housing" && (p.includes("room") || p.includes("rooms"))) {
      entityType = "room";
      action = `إضافة غرفة جديدة: ${roomDisplay}`;
      summary = `تم إنشاء ${roomDisplay} بسعة ${reqBody?.capacity || 1} ونوع ${reqBody?.roomType || "STANDARD"}`;
    } else if (module === "profiles") {
      entityType = "profile";
      const name =
        `${reqBody?.firstName || ""} ${reqBody?.lastName || ""}`.trim();
      action = `إضافة موظف/بروفايل جديد: ${name}`;
      summary = `تم تسجيل ملف موظف جديد: ${name} برقم وظيفي: ${reqBody?.employeeId || ""}`;
    } else if (module === "reservations") {
      entityType = "reservation";
      const name =
        `${reqBody?.firstName || ""} ${reqBody?.lastName || ""}`.trim();
      action = `إنشاء حجز جديد: ${name}${roomNum ? ` في الغرفة رقم ${roomNum}` : ""}`;
      summary = `تم إنشاء حجز جديد للضيف ${name}${roomNum ? ` في الغرفة رقم ${roomNum}` : ""} من ${reqBody?.checkInDate || ""} إلى ${reqBody?.checkOutDate || ""}`;
    } else if (module === "maintenance") {
      entityType = "maintenance";
      action = `إنشاء بلاغ صيانة في ${roomDisplay}: ${reqBody?.title || reqBody?.description?.slice(0, 30) || ""}`;
      summary = `تم فتح بلاغ صيانة في ${roomDisplay} بأولوية ${reqBody?.priority || "عادية"}`;
    } else if (module === "users") {
      entityType = "user";
      action = `إضافة مستخدم جديد: ${reqBody?.username || ""}`;
      summary = `تم إنشاء حساب مستخدم جديد ${reqBody?.username || ""} بأدوار: ${Array.isArray(reqBody?.roles) ? reqBody.roles.join(", ") : ""}`;
    } else {
      action = `إضافة عنصر جديد في ${module}`;
      summary = `تم إنشاء سجل جديد في موديول ${module}`;
    }
  } else if (method === "PATCH" || method === "PUT") {
    actionType = "UPDATE";
    if (module === "users" && reqBody?.permissions) {
      actionType = "PERMISSIONS_CHANGE";
      entityType = "user";
      action = `تعديل صلاحيات المستخدم #${entityId || ""}`;
      summary = `تم تحديث مصفوفة الصلاحيات للمستخدم #${entityId || ""} وإعادة ضبط ${reqBody.permissions.length} صلاحية`;
    } else if (
      module === "housing" &&
      (p.includes("room") || p.includes("rooms") || reqBody?.status)
    ) {
      entityType = "room";
      if (reqBody?.status) {
        actionType = "STATUS_CHANGE";
        action = `تغيير حالة ${roomDisplay} إلى: ${reqBody.status}`;
        summary = `تم تحديث حالة ${roomDisplay} إلى ${reqBody.status}`;
      } else {
        action = `تعديل بيانات ${roomDisplay}`;
        summary = `تم تعديل بيانات ${roomDisplay}`;
      }
    } else if (module === "maintenance") {
      entityType = "maintenance";
      action = `تحديث بلاغ صيانة ${roomDisplay} إلى: ${reqBody?.status || "محدث"}`;
      summary = `تم تحديث بلاغ صيانة ${roomDisplay} إلى ${reqBody?.status || "محدث"}`;
    } else {
      action = `تعديل في ${module} #${entityId || ""}`;
      const changedKeys = Object.keys(reqBody || {}).filter(
        (k) => !["id", "createdAt", "updatedAt"].includes(k),
      );
      summary = `تم تعديل الحقول: [${changedKeys.join(", ")}] في السجل #${entityId || ""}`;
    }
  }

  return { action, actionType, module, entityType, entityId, summary };
}

export function auditLogMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // This middleware is mounted at app.use("/api", …), so req.path is relative
  // to that mount (e.g. "/auth/login"). Test the full originalUrl so the
  // "/api/…" skip patterns actually match.
  const skipPath = req.originalUrl || req.path;
  if (shouldSkipAuditLog(req.method, skipPath)) {
    next();
    return;
  }

  const originalJson = res.json.bind(res);

  res.json = (body: any) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      // If the route already logged this action itself (a self-log), skip the
      // generic auto-log entirely so the event is recorded exactly once. Routes
      // call logActivity before sending their success response, so by the time
      // this wrapper runs the flag is reliably set. This is what stops the
      // systemic duplicate pairs (route's rich log + this terse generic log)
      // across every self-logging module, not just auth.
      if ((req as any)[AUDIT_SELF_LOGGED]) {
        return originalJson(body);
      }
      try {
        const authUser = (req as any).authUser;
        const session = req.session as any;
        const portal = session?.portal;
        const userId =
          authUser?.id ?? portal?.profileDbId ?? session?.userId ?? undefined;
        const username =
          authUser?.username ??
          (portal ? `الموظف: ${portal.fullName}` : session?.username) ??
          "system";
        const userRole =
          (authUser?.roles && authUser.roles[0]) ??
          (portal ? "portal_employee" : session?.userRole) ??
          undefined;
        const propertyId =
          extractPropertyId(req, body) ?? portal?.propertyId ?? null;

        const analysis = analyzeMutation(
          req.method,
          req.originalUrl || req.path,
          req.body,
          body,
          req.params,
        );

        const sanitizedReqBody = sanitize(req.body);
        const sanitizedResBody = compactResponsePayload(sanitize(body));

        const roomNum =
          body?.roomNumber ||
          body?.room?.roomNumber ||
          body?.newRoom?.roomNumber ||
          req.body?.roomNumber ||
          req.body?.toRoomNumber ||
          undefined;

        const detailsObj: Record<string, any> = {
          summary: analysis.summary,
          ...(roomNum ? { roomNumber: roomNum } : {}),
          method: req.method,
          endpoint: redactUrlQuery(req.originalUrl || req.url),
          params: sanitize(req.params),
          query: sanitize(req.query),
          requestPayload: sanitizedReqBody,
          responsePayload: sanitizedResBody,
          changedFields:
            req.body && typeof req.body === "object"
              ? Object.keys(req.body)
              : [],
        };

        logActivity({
          req,
          propertyId,
          username,
          userId,
          userRole,
          action: analysis.action,
          actionType: analysis.actionType,
          module: analysis.module,
          entityType: analysis.entityType,
          entityId: analysis.entityId,
          details: detailsObj,
          severity:
            analysis.actionType === "DELETE"
              ? "warning"
              : analysis.actionType === "PERMISSIONS_CHANGE"
                ? "warning"
                : "info",
        }).catch((err) => {
          console.error("[auditLogMiddleware] Error logging activity:", err);
        });
      } catch (err) {
        console.error("[auditLogMiddleware] Failed to process audit log:", err);
      }
    }
    return originalJson(body);
  };

  next();
}
