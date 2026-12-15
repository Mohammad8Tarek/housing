/**
 * middlewares/rate-limit.ts
 *
 * الإضافات:
 * 1. resetLoginAttempts() — تُستدعى بعد نجاح الدخول
 * 2. تنظيف دوري للـ store
 * 3. Redis integration for distributed rate limiting across instances
 */

import type { Request, Response, NextFunction } from "express";
import { getRedisConnection } from "@workspace/queue";
import { logger } from "../lib/logger.js";

interface StoreEntry {
  count: number;
  resetTime: number;
  blocked?: boolean;
}
const store = new Map<string, StoreEntry>();

// تنظيف كل 5 دقائق مع cleanup على shutdown
const cleanupInterval = setInterval(
  () => {
    const now = Date.now();
    for (const [key, val] of store.entries()) {
      if (val.resetTime < now) store.delete(key);
    }
  },
  5 * 60 * 1000,
);

export function clearRateLimitStore(): void {
  clearInterval(cleanupInterval);
  store.clear();
}

function getIp(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? "unknown";
}

/**
 * Login rate-limit key: per IP *and* per submitted identifier.
 *
 * Staff housing shares one NAT/Wi-Fi public IP, so an IP-only key let a handful
 * of residents' failed logins lock out the whole building. Keying by
 * IP+identifier gives each account its own small budget; per-account brute
 * force is still stopped by the account-lockout in the login handlers, and
 * volumetric abuse from one IP by the global apiRateLimit.
 */
export function loginAttemptKey(prefix: string, req: Request): string {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw =
    body.profileId ??
    body.employeeId ??
    body.username ??
    body.email ??
    body.phone ??
    body.identifier ??
    "?";
  const id = String(raw).trim().toLowerCase().slice(0, 80) || "?";
  return `${prefix}:${getIp(req)}:${id}`;
}

const EXEMPT_PATHS = [
  /^\/api\/health/,
  /^\/api\/notifications/,
  /^\/api\/auth\/me/,
  /^\/api\/portal-notifications/,
  /^\/api\/activity-logs/,
];

function createRateLimiter(opts: {
  windowMs: number;
  max: number;
  message?: string;
  keyFn?: (req: Request) => string;
}) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    // Exempt background polling and health check routes
    if (EXEMPT_PATHS.some((p) => p.test(req.originalUrl || req.path))) {
      next();
      return;
    }

    const key = opts.keyFn ? opts.keyFn(req) : getIp(req);
    const now = Date.now();
    const redis = getRedisConnection();

    if (redis) {
      try {
        const redisKey = `ratelimit:${key}`;
        // Increment the key
        const currentCount = await redis.incr(redisKey);

        // If it's the first request in the window, set the expiry
        if (currentCount === 1) {
          await redis.pexpire(redisKey, opts.windowMs);
        } else {
          // If the key has no expiry (shouldn't happen, but just in case), set it
          const ttl = await redis.pttl(redisKey);
          if (ttl === -1) {
            await redis.pexpire(redisKey, opts.windowMs);
          }
        }

        if (currentCount > opts.max) {
          const ttl = await redis.pttl(redisKey);
          const retryAfter = Math.ceil(ttl / 1000);
          res.set("Retry-After", String(Math.max(1, retryAfter)));
          res.status(429).json({
            error: opts.message ?? "Too many requests.",
            retryAfter: Math.max(1, retryAfter),
          });
          return;
        }

        next();
        return;
      } catch (err) {
        // Fallback to in-memory if Redis errors out
        logger.warn({ err }, "Redis rate limit failed, falling back to memory");
      }
    }

    // In-Memory Fallback
    const entry = store.get(key);

    if (!entry || entry.resetTime < now) {
      store.set(key, { count: 1, resetTime: now + opts.windowMs });
      next();
      return;
    }

    entry.count++;
    if (entry.count > opts.max) {
      const retryAfter = Math.ceil((entry.resetTime - now) / 1000);
      res.set("Retry-After", String(retryAfter));
      res
        .status(429)
        .json({ error: opts.message ?? "Too many requests.", retryAfter });
      return;
    }

    next();
  };
}

export const loginRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many login attempts. Try again after 15 minutes.",
  keyFn: (req) => loginAttemptKey("login", req),
});

export const portalLoginRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message:
    "Too many profile portal login attempts. Try again after 15 minutes.",
  keyFn: (req) => loginAttemptKey("portal_login", req),
});

/**
 * Account-level portal login budget, keyed on the normalized identifier alone
 * (no IP), so guessing one resident's password from many addresses is bounded
 * too. Sits next to the IP+identifier limiter above and the per-account
 * lockout in the login handler.
 */
export function portalAccountKey(prefix: string, req: Request): string {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw = body.profileId ?? body.employeeId ?? "?";
  // Same account however its digits are typed: recovery maps Arabic-Indic
  // digits to ASCII, so each spelling must share one budget.
  const id =
    String(raw)
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/\s+/g, "")
      .toLowerCase()
      .slice(0, 80) || "?";
  return `${prefix}:acct:${id}`;
}

export const portalLoginAccountRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message:
    "Too many login attempts for this account. Try again after 15 minutes.",
  keyFn: (req) => portalAccountKey("portal_login", req),
});

// Resident self-service recovery (national ID + birth date + room). The answer
// to a correct guess is a reset token, so it is held to a much smaller budget
// than login: per identifier (any IP) and per IP (any identifier).
export const portalRecoveryAccountRateLimit = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: "Too many password recovery attempts. Try again after 1 hour.",
  keyFn: (req) => portalAccountKey("portal_recovery", req),
});

export const portalRecoveryIpRateLimit = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: "Too many password recovery attempts. Try again after 1 hour.",
  keyFn: (req) => `portal_recovery:ip:${getIp(req)}`,
});

// Resident password change (needs the current password): bounded per account
// so a stolen session can't be used to guess the current password.
export const portalChangePasswordRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many password change attempts. Try again after 15 minutes.",
  keyFn: (req) => {
    const portal = (req.session as any)?.portal;
    return portal?.profileId
      ? `portal_change_pw:${portal.propertyId}:${portal.profileId}`
      : `portal_change_pw:ip:${getIp(req)}`;
  },
});

export const apiRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5000, // Generous quota of 5000 requests / minute
  keyFn: (req) => {
    const userId = (req as any).authUser?.id ?? (req.session as any)?.userId;
    return userId ? `api:user:${userId}` : `api:ip:${getIp(req)}`;
  },
});

export const changePasswordRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5,
  message: "Too many password change attempts. Try again after 1 minute.",
  keyFn: (req) =>
    `change_pw:${getIp(req)}:${(req.session as any)?.userId ?? "anon"}`,
});

// Admin password-recovery (forgot-password OTP request / verify / reset). Keyed
// by IP + submitted identifier like login, so one shared building IP can't be
// locked out, while targeted OTP brute force against one account is bounded.
export const forgotPasswordRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many password reset attempts. Try again after 15 minutes.",
  keyFn: (req) => loginAttemptKey("forgot_pw", req),
});
// Same endpoints, per IP whatever identifier is typed: changing the username or
// email in each request does not get a fresh budget.
export const forgotPasswordIpRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many password reset attempts. Try again after 15 minutes.",
  keyFn: (req) => `forgot_pw:ip:${getIp(req)}`,
});

// Re-checking the password of a signed-in user before a sensitive change
// (two-step verification reset): bounded so a stolen session cannot guess it.
export const reauthRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many attempts. Try again after 15 minutes.",
  keyFn: (req) =>
    `reauth:${getIp(req)}:${(req.session as any)?.userId ?? "anon"}`,
});

export const portalRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  max: 200,
  message: "Too many portal requests.",
  keyFn: (req) => {
    const empId = (req.session as any)?.portal?.profileId;
    return empId ? `portal:emp:${empId}` : `portal:ip:${getIp(req)}`;
  },
});

/**
 * resetLoginAttempts — يمسح عداد login بعد نجاح الدخول.
 */
export async function resetLoginAttempts(req: Request): Promise<void> {
  const key = loginAttemptKey("login", req);

  const redis = getRedisConnection();
  if (redis) {
    try {
      await redis.del(`ratelimit:${key}`);
    } catch (err) {
      logger.warn({ err }, "Failed to clear Redis rate limit on login success");
    }
  }

  store.delete(key);
}
