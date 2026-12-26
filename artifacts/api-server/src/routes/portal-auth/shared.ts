// Helpers shared by the portal-auth route modules.
import { withTenant } from "@workspace/db";
import {
  assignmentsTable,
  profilesTable,
  profilePortalAccountsTable,
} from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { logger } from "../../lib/logger.js";
import { adoptStoredPortalSession } from "../../lib/header-session.js";
import {
  isPasswordChangeExemptPath,
  sendPasswordChangeRequired,
} from "../../lib/portal-password-gate.js";

export const MAX_FAILED = 5;

export const LOCK_MINUTES = 15;

export const BLOCKED_PROFILE_STATUSES = new Set([
  "LEFT",
  "DEPARTED",
  "TERMINATED",
  "SUSPENDED",
  "INACTIVE",
]);

export function isProfileActiveForPortal(
  status: string | null | undefined,
): boolean {
  if (!status) return true;
  return !BLOCKED_PROFILE_STATUSES.has(status.trim().toUpperCase());
}

const isTransferredAway = (status: string | null | undefined): boolean =>
  String(status ?? "")
    .trim()
    .toUpperCase() === "TRANSFERRED";

/** What one hotel knows about the person signing in. */
export interface PortalIdentity {
  emp: { status?: string | null };
  acc?: { isActive?: boolean | null } | null;
  /** They live in this hotel now. */
  hasStay: boolean;
}

/**
 * The hotel a resident signs in to when several hotels have a profile with
 * their staff code (they were moved between hotels): one with a working
 * account, best where they live now, and never the profile a move left behind
 * when there is another. Equal ones keep the order given.
 */
export function pickPortalIdentity<T extends PortalIdentity>(
  found: readonly (T | null | undefined)[],
): T | null {
  const score = (p: T) =>
    (p.acc?.isActive ? 4 : 0) +
    (p.hasStay ? 2 : 0) +
    (isProfileActiveForPortal(p.emp.status) && !isTransferredAway(p.emp.status)
      ? 1
      : 0);
  let best: T | null = null;
  for (const p of found) {
    if (p?.emp && (!best || score(p) > score(best))) best = p;
  }
  return best;
}

/** Whether the profile has an active stay in the tenant's hotel. */
export async function hasActiveStay(
  tenantDb: any,
  profileRowId: number,
): Promise<boolean> {
  const [stay] = await tenantDb
    .select({ id: assignmentsTable.id })
    .from(assignmentsTable)
    .where(
      and(
        eq(assignmentsTable.profileId, profileRowId),
        eq(assignmentsTable.status, "ACTIVE"),
      ),
    )
    .limit(1);
  return Boolean(stay);
}

export function portalSession(req: any) {
  return req.session?.portal as
    | {
        profileDbId: number;
        profileId: string;
        propertyId: number;
        fullName: string;
        /** Copy of the account flag, kept for the global /api gate. */
        mustChangePassword?: boolean;
      }
    | undefined;
}

export async function requirePortalAuth(req: any, res: any, next: any) {
  const sess = portalSession(req);
  if (!sess) {
    // Native app fallback: restore session from X-Session-Id header (app.ts
    // normally did this already; kept for routers mounted without it).
    const xSid = req.headers["x-session-id"] as string | undefined;

    if (!xSid || !req.sessionStore) {
      logger.warn(
        {
          debugInfo: {
            hasCookie: !!req.headers["cookie"],
            portalInSession: !!(req.session as any)?.portal,
          },
        },
        "[portal-auth] 401 — no portal session, no X-Session-Id",
      );
      res.status(401).json({ success: false, message: "Not authenticated" });
      return;
    }

    req.sessionStore.get(xSid, (err: any, storedSess: any) => {
      if (
        !err &&
        storedSess &&
        adoptStoredPortalSession(req, xSid, storedSess)
      ) {
        checkProfileIsActive(req, res, next);
        return;
      }
      // (no session ids in logs: they are bearer credentials)
      logger.warn(
        {
          debugInfo: {
            storeError: err?.message,
            storeFound: !!storedSess,
            storeHasPortal: !!storedSess?.portal,
          },
        },
        "[portal-auth] 401 — X-Session-Id fallback",
      );
      res.status(401).json({ success: false, message: "Not authenticated" });
    });
    return;
  }

  checkProfileIsActive(req, res, next);
}

/**
 * Current state of the signed-in resident: whether the profile may still use
 * the portal, whether the account is on and whether it must change its
 * password. `null` fields mean "unknown" (row missing or database unreachable).
 */
export async function loadPortalAccessState(sess: {
  profileDbId: number;
  profileId: string;
  propertyId: number;
}): Promise<{
  profileStatus: string | null | undefined;
  profileFound: boolean;
  accountActive: boolean | null;
  mustChangePassword: boolean | null;
}> {
  return withTenant(sess.propertyId, async (tenantDb) => {
    const [emp] = await tenantDb
      .select({ status: profilesTable.status })
      .from(profilesTable)
      .where(eq(profilesTable.id, sess.profileDbId))
      .limit(1);
    const [account] = await tenantDb
      .select({
        isActive: profilePortalAccountsTable.isActive,
        mustChangePassword: profilePortalAccountsTable.mustChangePassword,
      })
      .from(profilePortalAccountsTable)
      .where(eq(profilePortalAccountsTable.profileId, sess.profileId))
      .orderBy(desc(profilePortalAccountsTable.id))
      .limit(1);
    return {
      profileStatus: emp?.status,
      profileFound: Boolean(emp),
      accountActive: account ? Boolean(account.isActive) : null,
      mustChangePassword: account ? Boolean(account.mustChangePassword) : null,
    };
  });
}

/** Keep the session's copy of the flag in step with the account. */
export function syncSessionPasswordFlag(req: any, mustChange: boolean): void {
  const portal = req.session?.portal;
  if (portal && Boolean(portal.mustChangePassword) !== mustChange) {
    portal.mustChangePassword = mustChange;
  }
}

/**
 * Checks a portal request may go on: the profile is still active, and the
 * account does not have to change its password first (unless this is one of
 * the change-password / session-info / logout endpoints). Sends 401/403 and
 * returns false otherwise.
 */
export async function assertPortalAccess(req: any, res: any): Promise<boolean> {
  const sess = portalSession(req);
  if (!sess) {
    res.status(401).json({ success: false, message: "Not authenticated" });
    return false;
  }

  let state: Awaited<ReturnType<typeof loadPortalAccessState>> | null = null;
  try {
    state = await loadPortalAccessState(sess);
  } catch (err) {
    // If the DB is unreachable, fail open for the active-profile check (as
    // before) but keep the last known password flag from the session.
    logger.warn({ err }, "[portal-auth] access state lookup failed");
  }

  if (state?.profileFound && !isProfileActiveForPortal(state.profileStatus)) {
    req.session.destroy(() => {});
    res.status(403).json({
      success: false,
      message: "ليس لديك صلاحية الدخول إلى البوابة",
    });
    return false;
  }

  // Moved to another hotel and the account went along: this session is still in
  // the old hotel, so sign in again (login picks the new one).
  if (
    isTransferredAway(state?.profileStatus) &&
    state?.accountActive === false
  ) {
    req.session.destroy(() => {});
    res.status(401).json({
      success: false,
      code: "MOVED_TO_OTHER_HOTEL",
      message:
        "تم نقلك إلى فندق آخر، سجّل الدخول مرة أخرى / You were moved to another hotel, please sign in again",
    });
    return false;
  }

  const mustChange =
    state?.mustChangePassword ?? sess.mustChangePassword === true;
  syncSessionPasswordFlag(req, mustChange);
  if (mustChange && !isPasswordChangeExemptPath(req)) {
    sendPasswordChangeRequired(res);
    return false;
  }
  return true;
}

export async function checkProfileIsActive(req: any, res: any, next: any) {
  if (await assertPortalAccess(req, res)) next();
}

export const LoginSchema = z
  .object({
    profileId: z.string().min(1).optional(),
    employeeId: z.string().min(1).optional(),
    password: z.string().min(1),
  })
  .refine((d) => Boolean(d.profileId || d.employeeId), {
    message: "profileId or employeeId is required",
  });

export const ChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(6, "Password must be at least 6 characters"),
    confirmPassword: z.string().min(1),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

/**
 * Forced first change: the current (default or admin-set) password must be
 * given again, so a session alone can't set a new password. The one exception
 * is a session that proved the password at login moments ago (see
 * FIRST_LOGIN_GRACE_MS): older app builds send no current password.
 */
export const FirstLoginResetSchema = z
  .object({
    currentPassword: z.string().min(1).optional(),
    newPassword: z
      .string()
      .min(6, "Password must be at least 6 characters")
      .max(128),
    confirmPassword: z.string().optional(),
  })
  .refine(
    (d) =>
      d.confirmPassword === undefined || d.confirmPassword === d.newPassword,
    { message: "Passwords do not match", path: ["confirmPassword"] },
  );

/**
 * Older Android builds show a first-login screen without a "current password"
 * field. A resident who typed the password at login within this window has
 * already proved it, so the change is accepted without it.
 */
export const FIRST_LOGIN_GRACE_MS = 15 * 60 * 1000;

export function passwordProvedRecently(
  portal: { passwordVerifiedAt?: unknown } | null | undefined,
  now: number = Date.now(),
): boolean {
  const at = Number(portal?.passwordVerifiedAt);
  return (
    Number.isFinite(at) &&
    at > 0 &&
    now - at >= 0 &&
    now - at <= FIRST_LOGIN_GRACE_MS
  );
}

export function toAsciiDigits(str: string): string {
  return (str ?? "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

export function normalizeDateOnly(val: unknown): string {
  if (!val) return "";
  if (val instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, "0");
    const y = val.getFullYear();
    const m = pad(val.getMonth() + 1);
    const d = pad(val.getDate());
    return `${y}-${m}-${d}`;
  }
  let str = toAsciiDigits(String(val)).trim();
  // YYYY-MM-DD or YYYY/MM/DD
  const ymd = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(str);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(str);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return str;
}

export const ForgotPasswordVerifySchema = z
  .object({
    profileId: z.string().optional(),
    employeeId: z.string().optional(),
    nationalId: z.string().min(1, "National ID is required"),
    roomNumber: z.string().min(1, "Room number is required"),
    dateOfBirth: z.string().min(1, "Date of birth is required"),
  })
  .refine((data) => Boolean((data.profileId || data.employeeId || "").trim()), {
    message: "Missing required fields",
  });

export const ForgotPasswordResetSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(6, "Password must be at least 6 characters"),
  confirmPassword: z.string().min(1),
});
