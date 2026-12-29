/**
 * Request body size limits (JSON and form bodies).
 *
 * Files are uploaded inline as base64 inside JSON, so signed-in users keep the
 * large limit. Requests with no signed-in session (login, password recovery,
 * anything an anonymous caller can reach) get a small limit, so nobody can tie
 * up the server's memory with huge bodies without an account. The few routes
 * that take files or bulk data without a session (public room-service photo,
 * HR sync push, HR link bridge, gate devices) get a medium limit.
 */
import type { Request } from "express";

export const SIGNED_IN_BODY_LIMIT = "50mb";
export const MACHINE_BODY_LIMIT = "15mb";
export const ANONYMOUS_BODY_LIMIT = "1mb";

export type BodyLimitTier = "signedIn" | "machine" | "anonymous";

const MACHINE_PATH_PREFIXES = [
  "/api/public/",
  "/api/gate/",
  "/api/hr-sync/",
  "/api/hr-link/bridge/",
];

export function bodyLimitTier(req: Request): BodyLimitTier {
  const session = req.session as any;
  if (session?.userId || session?.portal) return "signedIn";
  const path = req.path || "";
  if (MACHINE_PATH_PREFIXES.some((p) => path.startsWith(p))) return "machine";
  return "anonymous";
}
