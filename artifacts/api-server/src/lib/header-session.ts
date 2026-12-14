/**
 * Restore a resident portal session presented by header.
 *
 * The employee portal's Android app (Capacitor, no cookie jar) sends its
 * session id as `X-Session-Id` (or `Authorization: Bearer <sid>`). Only portal
 * sessions may be presented this way; admin sessions stay cookie-only.
 *
 * The stored session is adopted *under its own id* (req.sessionID +
 * store.createSession) instead of being copied into the fresh session that
 * express-session generated for the cookie-less request. That way:
 *  - logout's `req.session.destroy()` deletes the header session itself, so
 *    the app's token stops working;
 *  - saving the session updates that same row instead of inserting a new
 *    session row on every request.
 */
import type { NextFunction, Request, Response } from "express";

type StoreLike = {
  get(sid: string, cb: (err: unknown, sess?: any) => void): void;
  createSession?: (req: any, sess: any) => any;
};

const IGNORED_VALUES = new Set(["", "undefined", "null", "session_active"]);

/** The session id the request presents by header, or null. */
export function headerSessionId(req: Request): string | null {
  const auth = req.headers["authorization"];
  const raw =
    req.headers["x-session-id"] ||
    (typeof auth === "string" ? auth.replace(/^Bearer\s+/i, "") : undefined);
  let sid = typeof raw === "string" ? raw.trim() : "";
  if (IGNORED_VALUES.has(sid)) return null;

  // Accept a signed cookie value pasted as the header (s:<sid>.<sig>).
  if (sid.startsWith("s%3A") || sid.startsWith("s:")) {
    let decoded = sid;
    try {
      decoded = decodeURIComponent(sid);
    } catch {
      return null;
    }
    decoded = decoded.slice(2);
    const dotIndex = decoded.indexOf(".");
    if (dotIndex > 0) sid = decoded.slice(0, dotIndex);
  }
  return sid || null;
}

/**
 * Make `storedSess` (read from the store under `sid`) the request's session.
 * Returns false (and changes nothing) unless it is a portal session.
 */
export function adoptStoredPortalSession(
  req: Request,
  sid: string,
  storedSess: any,
): boolean {
  const store = (req as any).sessionStore as StoreLike | undefined;
  if (
    !storedSess?.portal ||
    !storedSess.cookie ||
    typeof store?.createSession !== "function"
  ) {
    return false;
  }
  (req as any).sessionID = sid;
  store.createSession(req, storedSess);
  return true;
}

/**
 * Middleware run right after express-session: when the request carries no
 * signed-in session by cookie, restore a portal session named by header.
 */
export function restoreHeaderPortalSession(store: StoreLike | undefined) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const current = req.session as any;
    if (current?.userId || current?.portal) {
      next();
      return;
    }
    const sid = headerSessionId(req);
    if (!sid || !store || typeof store.get !== "function") {
      next();
      return;
    }
    store.get(sid, (err, storedSess) => {
      if (!err && storedSess) adoptStoredPortalSession(req, sid, storedSess);
      next();
    });
  };
}
