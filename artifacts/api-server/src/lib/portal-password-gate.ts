/**
 * Mandatory portal password change.
 *
 * While a resident's portal account has `mustChangePassword = true` (a new
 * account on the default password, or a password an admin reset or set), the
 * resident may only reach the few endpoints needed to change the password,
 * read their own session info, or sign out. Every other portal endpoint
 * answers 403 with the stable code PASSWORD_CHANGE_REQUIRED, which the portal
 * app turns into its forced change-password screen.
 *
 * Two layers use this module:
 *  - requirePortalAuth (and the gate pass / WebSocket / presence paths) read
 *    the flag from the database, so it holds even for sessions created before
 *    the flag was set;
 *  - `portalPasswordChangeGate`, mounted on /api, reads a copy of the flag kept
 *    in the portal session, so any portal-only session is held back even on a
 *    route that forgets requirePortalAuth.
 */
import type { NextFunction, Request, Response } from "express";

export const PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED";

/** Endpoints a resident can still call before changing the password. */
const EXEMPT_PATHS = new Set([
  "/api/portal-auth/me",
  "/api/portal-auth/change-password",
  "/api/portal-auth/first-login-reset",
  "/api/portal-auth/logout",
  "/api/portal-auth/login",
  "/api/portal-auth/ping",
  "/api/portal-auth/forgot-password/verify",
  "/api/portal-auth/forgot-password/reset",
  // Logout cleanup: only removes this device's push registration.
  "/api/push/unsubscribe",
  "/api/push/unregister-device",
  "/api/push/vapid-key",
  "/api/ping",
  "/api/healthz",
]);

/** Unauthenticated public endpoints (branding, public surveys). */
const EXEMPT_PREFIXES = ["/api/public/"];

function requestPath(req: Request): string {
  const raw = String(req.originalUrl || req.url || "").split("?")[0] || "/";
  const trimmed = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  return trimmed.toLowerCase();
}

export function isPasswordChangeExemptPath(req: Request): boolean {
  const path = requestPath(req);
  if (EXEMPT_PATHS.has(path)) return true;
  return EXEMPT_PREFIXES.some((p) => path.startsWith(p));
}

export function sendPasswordChangeRequired(res: Response): void {
  res.status(403).json({
    success: false,
    code: PASSWORD_CHANGE_REQUIRED,
    message:
      "يجب تغيير كلمة المرور أولاً / You must change your password before continuing",
    error: "Password change required",
  });
}

/**
 * Global guard (mounted on /api): a portal-only session whose account must
 * change its password reaches only the exempt endpoints. Sessions that also
 * carry an admin login are left to the admin permission checks.
 */
export function portalPasswordChangeGate(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const session = req.session as any;
  const portal = session?.portal;
  if (
    portal &&
    !session?.userId &&
    portal.mustChangePassword === true &&
    !isPasswordChangeExemptPath(req)
  ) {
    sendPasswordChangeRequired(res);
    return;
  }
  next();
}
