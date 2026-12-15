/**
 * Keep internal error details out of HTTP 500 replies.
 *
 * Many route handlers answer a caught error with
 * `res.status(500).json({ error: err.message })`, which can show table and
 * column names, SQL, file paths or stack traces to the caller. This wraps
 * res.json once, for every route: a 500 reply keeps its shape (success, code,
 * ...) but its text fields are replaced with a generic message, and the
 * original text goes to the server log instead. 4xx replies (validation and
 * other messages meant for the user) and 502/503 replies are left alone.
 */
import type { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger.js";

const DETAIL_KEYS = [
  "error",
  "message",
  "details",
  "detail",
  "stack",
  "hint",
  "sql",
  "query",
] as const;

const GENERIC_AR = "حدث خطأ في السيرفر";
const GENERIC_EN = "Internal server error";
const GENERIC = new Set([
  GENERIC_AR,
  GENERIC_EN,
  `${GENERIC_AR} / ${GENERIC_EN}`,
  "Internal error",
]);

/** The body to send for a 500 reply (unchanged if it holds no detail text). */
export function redactInternalErrorBody(
  body: unknown,
  arabic: boolean,
): { body: unknown; hidden: Record<string, unknown> | null } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { body, hidden: null };
  }
  const src = body as Record<string, unknown>;
  const hidden: Record<string, unknown> = {};
  for (const k of DETAIL_KEYS) {
    const v = src[k];
    if (v == null || typeof v === "boolean") continue;
    if (typeof v === "string" && GENERIC.has(v.trim())) continue;
    hidden[k] = v;
  }
  if (Object.keys(hidden).length === 0) return { body, hidden: null };

  const generic = arabic ? GENERIC_AR : GENERIC_EN;
  const safe: Record<string, unknown> = { ...src };
  for (const k of DETAIL_KEYS) delete safe[k];
  if ("message" in src) safe["message"] = generic;
  if ("error" in src || !("message" in src)) safe["error"] = generic;
  return { body: safe, hidden };
}

export function hideInternalErrorDetails(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const originalJson = res.json.bind(res);
  res.json = ((body?: unknown) => {
    if (res.statusCode === 500) {
      const arabic = String(req.headers["accept-language"] ?? "")
        .toLowerCase()
        .startsWith("ar");
      const result = redactInternalErrorBody(body, arabic);
      if (result.hidden) {
        logger.error(
          {
            method: req.method,
            url: (req.originalUrl || req.url || "").split("?")[0],
            detail: result.hidden,
          },
          "500 reply: error detail hidden from the client",
        );
        return originalJson(result.body);
      }
    }
    return originalJson(body);
  }) as Response["json"];
  next();
}
