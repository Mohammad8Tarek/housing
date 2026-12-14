import { Router, type RequestHandler } from "express";
import { db, withTenant } from "@workspace/db";
import {
  profilesTable,
  profilePortalAccountsTable,
  propertiesTable,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { logActivity } from "../../lib/activity-logger.js";
import {
  portalLoginRateLimit,
  portalLoginAccountRateLimit,
  portalChangePasswordRateLimit,
} from "../../middlewares/rate-limit.js";
import { configuredDefaultPortalPassword } from "../../lib/portal-accounts.js";
import {
  MAX_FAILED,
  LOCK_MINUTES,
  isProfileActiveForPortal,
  portalSession,
  requirePortalAuth,
  LoginSchema,
  ChangePasswordSchema,
  FirstLoginResetSchema,
  passwordProvedRecently,
  syncSessionPasswordFlag,
} from "./shared.js";
import { logger } from "../../lib/logger.js";

const router: Router = Router();

router.get("/ping", (req, res) => {
  res.json({ success: true, message: "pong_deployed" });
});

// Per IP+identifier, then per identifier alone (any IP).
const loginLimits: RequestHandler = (req, res, next) =>
  portalLoginRateLimit(req, res, (err?: unknown) =>
    err ? next(err) : portalLoginAccountRateLimit(req, res, next),
  );

router.post("/login", loginLimits, async (req, res): Promise<void> => {
  try {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "profileId or employeeId and password are required",
      });
      return;
    }

    const profileId = (
      parsed.data.profileId ||
      parsed.data.employeeId ||
      ""
    ).trim();
    const { password } = parsed.data;

    // Cross-Tenant Search to find the profile (parallelized)
    const properties = await db
      .select({ id: propertiesTable.id })
      .from(propertiesTable);

    const results = await Promise.all(
      properties.map(async (p) => {
        try {
          return await withTenant(p.id, async (tenantDb) => {
            const [emp] = await tenantDb
              .select()
              .from(profilesTable)
              .where(eq(profilesTable.profileId, profileId.trim()))
              .limit(1);
            if (!emp) return null;
            // ✅ Always pick the most recent account (DESC) to avoid stale duplicates
            const [acc] = await tenantDb
              .select()
              .from(profilePortalAccountsTable)
              .where(eq(profilePortalAccountsTable.profileId, profileId.trim()))
              .orderBy(sql`id DESC`)
              .limit(1);
            return { emp, acc, propertyId: p.id };
          });
        } catch (error: any) {
          logger.warn(
            { err: error, propertyId: p.id },
            `[Portal Login] Skipping property ${p.id} due to error`,
          );
          return null;
        }
      }),
    );

    let profile: any = null;
    let account: any = null;
    let targetPropertyId: number | null = null;

    for (const found of results) {
      if (!found?.emp) continue;
      if (!profile) {
        profile = found.emp;
        account = found.acc;
        targetPropertyId = found.propertyId;
      }
      if (found.acc?.isActive) {
        profile = found.emp;
        account = found.acc;
        targetPropertyId = found.propertyId;
        break;
      }
    }

    if (!profile) {
      res
        .status(401)
        .json({ success: false, message: "Invalid profile ID or password" });
      return;
    }

    // Block non-active profiles (e.g. SUSPENDED, DEPARTED, INACTIVE)
    if (!isProfileActiveForPortal(profile.status)) {
      res.status(403).json({
        success: false,
        message: "ليس لديك صلاحية الدخول إلى البوابة",
      });
      return;
    }

    if (!account || !account.isActive) {
      res.status(401).json({
        success: false,
        message: "Portal access not enabled for this profile",
      });
      return;
    }

    if (account.lockedUntil && account.lockedUntil > new Date()) {
      const minutes = Math.ceil(
        (account.lockedUntil.getTime() - Date.now()) / 60000,
      );
      res.status(429).json({
        success: false,
        message: `Account locked. Try again in ${minutes} minute(s).`,
      });
      return;
    }

    const valid = await bcrypt.compare(password, account.passwordHash);
    if (!valid) {
      // Atomic SQL increment to prevent race-condition undercounting on parallel failed logins
      const [updatedAcc] = await withTenant(
        targetPropertyId!,
        async (tenantDb) => {
          await tenantDb
            .update(profilePortalAccountsTable)
            .set({
              failedAttempts: sql`${profilePortalAccountsTable.failedAttempts} + 1`,
              lockedUntil: sql`CASE
              WHEN ${profilePortalAccountsTable.failedAttempts} + 1 >= ${MAX_FAILED}
              THEN NOW() + INTERVAL '1 minute' * ${LOCK_MINUTES}
              ELSE NULL
            END`,
              updatedAt: new Date(),
            })
            .where(eq(profilePortalAccountsTable.id, account.id));

          return tenantDb
            .select()
            .from(profilePortalAccountsTable)
            .where(eq(profilePortalAccountsTable.id, account.id))
            .limit(1);
        },
      );

      const isLocked =
        updatedAcc.lockedUntil && new Date(updatedAcc.lockedUntil) > new Date();

      await logActivity({
        req,
        propertyId: targetPropertyId!,
        username: profileId,
        userRole: "profile",
        action: `محاولة دخول فاشلة - معرف الموظف: ${profileId}`,
        actionType: "LOGIN_FAILED",
        module: "profiles",
        entityType: "profile",
        entityId: profile.id,
        severity: "warning",
      });

      res.status(401).json({
        success: false,
        message: isLocked
          ? `Too many failed attempts. Account locked for ${LOCK_MINUTES} minutes.`
          : "Invalid profile ID or password",
      });
      return;
    }

    await withTenant(targetPropertyId!, async (tenantDb) => {
      await tenantDb
        .update(profilePortalAccountsTable)
        .set({
          failedAttempts: 0,
          lockedUntil: null,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(profilePortalAccountsTable.id, account.id));
    });

    await logActivity({
      req,
      propertyId: targetPropertyId!,
      username: profileId,
      userRole: "profile",
      action: `دخول الموظف: ${profile.firstName} ${profile.lastName}`,
      actionType: "LOGIN",
      module: "profiles",
      entityType: "profile",
      entityId: profile.id,
    });
    (req.session as any).portal = {
      profileDbId: profile.id,
      profileId: profile.profileId,
      propertyId: targetPropertyId,
      fullName: `${profile.firstName} ${profile.lastName}`,
      // Copy of the account flag for the global /api gate; the portal routes
      // re-read the account itself on every request.
      mustChangePassword: Boolean(account.mustChangePassword),
      // The password was checked just now; lets an older app finish the
      // forced first change without re-sending it (FIRST_LOGIN_GRACE_MS).
      passwordVerifiedAt: Date.now(),
    };

    const userObj = {
      id: profile.id,
      profileId: profile.profileId,
      employeeId: profile.profileId,
      firstName: profile.firstName,
      lastName: profile.lastName,
      fullName: `${profile.firstName} ${profile.lastName}`,
      jobTitle: profile.jobTitle || profile.position || "",
      position: profile.jobTitle || profile.position || "",
      department: profile.department || "",
      email: profile.email || "",
      phone: profile.phone || "",
      photoUrl: profile.photoUrl || null,
      nationalId: profile.nationalId || null,
      emergencyContact: profile.emergencyContact || null,
      hireDate: profile.hireDate || null,
      address: profile.address || null,
      nationality: profile.nationality || null,
      status: profile.status || "active",
      propertyId: targetPropertyId,
    };

    await new Promise<void>((resolve) => {
      req.session.save((err: any) => {
        if (err) logger.error({ err }, "[portal-login] session save error");
        resolve();
      });
    });

    res.json({
      success: true,
      sessionId: req.sessionID,
      mustChangePassword: Boolean(account.mustChangePassword),
      profile: userObj,
      employee: userObj,
    });
  } catch (error: any) {
    logger.error({ err: error }, "Portal login error");
    res
      .status(500)
      .json({ success: false, message: "حدث خطأ في الخادم / Server error" });
  }
});

router.get("/me", requirePortalAuth, async (req, res): Promise<void> => {
  try {
    const sess = portalSession(req)!;

    const result = await withTenant(sess.propertyId, async (tenantDb) => {
      const [profile] = await tenantDb
        .select()
        .from(profilesTable)
        .where(eq(profilesTable.id, sess.profileDbId))
        .limit(1);
      if (!profile) return null;
      const [account] = await tenantDb
        .select()
        .from(profilePortalAccountsTable)
        .where(eq(profilePortalAccountsTable.profileId, profile.profileId))
        .limit(1);
      return { profile, account };
    });

    if (!result) {
      res.status(404).json({ success: false, message: "Profile not found" });
      return;
    }

    // Block if profile was suspended/departed after login
    if (!isProfileActiveForPortal(result.profile.status)) {
      req.session.destroy(() => {});
      res.status(403).json({
        success: false,
        message: "ليس لديك صلاحية الدخول إلى البوابة",
      });
      return;
    }

    const userObj = {
      id: result.profile.id,
      profileId: result.profile.profileId,
      employeeId: result.profile.profileId,
      fullName: `${result.profile.firstName} ${result.profile.lastName}`,
      firstName: result.profile.firstName,
      lastName: result.profile.lastName,
      jobTitle:
        result.profile.jobTitle || (result.profile as any).position || "",
      position:
        result.profile.jobTitle || (result.profile as any).position || "",
      department: result.profile.department || "",
      nationality: result.profile.nationality || null,
      phone: result.profile.phone || "",
      email: result.profile.email || "",
      photoUrl: result.profile.photoUrl || null,
      nationalId: result.profile.nationalId || null,
      emergencyContact: result.profile.emergencyContact || null,
      gender: result.profile.gender || null,
      hireDate: result.profile.hireDate || null,
      address: result.profile.address || null,
      level: result.profile.level || null,
      status: result.profile.status || "active",
      propertyId: sess.propertyId,
    };

    res.json({
      success: true,
      profile: userObj,
      employee: userObj,
      mustChangePassword: result.account?.mustChangePassword ?? false,
      lastLoginAt:
        result.account?.lastLoginAt instanceof Date
          ? result.account.lastLoginAt.toISOString()
          : ((result.account?.lastLoginAt as unknown as string) ?? null),
    });
  } catch (error: any) {
    logger.error({ err: error }, "Portal /me error");
    res
      .status(500)
      .json({ success: false, message: "حدث خطأ في الخادم / Server error" });
  }
});

router.post(
  "/change-password",
  requirePortalAuth,
  portalChangePasswordRateLimit,
  async (req, res): Promise<void> => {
    const sess = portalSession(req)!;
    const parsed = ChangePasswordSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message ?? "Invalid input",
      });
      return;
    }

    const result = await withTenant(sess.propertyId, async (tenantDb) => {
      const [account] = await tenantDb
        .select()
        .from(profilePortalAccountsTable)
        .where(eq(profilePortalAccountsTable.profileId, sess.profileId))
        .orderBy(sql`id DESC`)
        .limit(1);
      if (!account) return { status: 404, message: "Account not found" };

      const valid = await bcrypt.compare(
        parsed.data.currentPassword,
        account.passwordHash,
      );
      if (!valid)
        return { status: 401, message: "Current password is incorrect" };

      if (parsed.data.newPassword === parsed.data.currentPassword) {
        return {
          status: 400,
          message: "New password must be different from current password",
        };
      }

      const newHash = await bcrypt.hash(parsed.data.newPassword, 12);
      await tenantDb
        .update(profilePortalAccountsTable)
        .set({
          passwordHash: newHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(profilePortalAccountsTable.id, account.id));

      const [profile] = await tenantDb
        .select()
        .from(profilesTable)
        .where(eq(profilesTable.profileId, sess.profileId))
        .limit(1);
      return { profile };
    });

    if (result.status) {
      res
        .status(result.status)
        .json({ success: false, message: result.message });
      return;
    }

    syncSessionPasswordFlag(req, false);

    if (result.profile) {
      await logActivity({
        req,
        propertyId: sess.propertyId,
        username: sess.profileId,
        userRole: "profile",
        action: `تغيير كلمة المرور - ${result.profile.firstName} ${result.profile.lastName}`,
        actionType: "UPDATE",
        module: "profiles",
        entityType: "profile",
        entityId: result.profile.id,
      });
    }

    res.json({ success: true, message: "Password changed successfully" });
  },
);

/**
 * Forced first change (account on a default or admin-set password). The
 * resident must prove the current password again: a session alone (e.g. a
 * leaked app session id) is not enough to take over the account.
 */
router.post(
  "/first-login-reset",
  requirePortalAuth,
  portalChangePasswordRateLimit,
  async (req, res): Promise<void> => {
    const sess = portalSession(req)!;
    const parsed = FirstLoginResetSchema.safeParse(req.body);
    const missingCurrent =
      parsed.success &&
      !parsed.data.currentPassword &&
      !passwordProvedRecently((req.session as any)?.portal);
    if (!parsed.success || missingCurrent) {
      res.status(400).json(
        missingCurrent
          ? {
              success: false,
              code: "CURRENT_PASSWORD_REQUIRED",
              message:
                "أدخل كلمة المرور الحالية. إذا لم يظهر هذا الحقل فحدّث التطبيق أو استخدم البوابة من المتصفح / Enter your current password. If the field is missing, update the app or use the portal in a web browser",
            }
          : {
              success: false,
              message:
                (!parsed.success && parsed.error.issues[0]?.message) ||
                "Invalid input",
            },
      );
      return;
    }
    const { currentPassword, newPassword } = parsed.data;

    const result = await withTenant(sess.propertyId, async (tenantDb) => {
      const [account] = await tenantDb
        .select()
        .from(profilePortalAccountsTable)
        .where(eq(profilePortalAccountsTable.profileId, sess.profileId))
        .orderBy(sql`id DESC`)
        .limit(1);
      if (!account) return { status: 404, message: "Account not found" };

      if (!account.mustChangePassword) {
        return {
          status: 400,
          message: "Password reset not required or already completed",
        };
      }

      // No current password only within the post-login grace window (checked
      // above); otherwise it must match.
      const valid =
        currentPassword === undefined ||
        (await bcrypt.compare(currentPassword, account.passwordHash));
      if (!valid) {
        return {
          status: 401,
          code: "INVALID_CURRENT_PASSWORD",
          message:
            "كلمة المرور الحالية غير صحيحة / Current password is incorrect",
        };
      }

      if (
        (currentPassword !== undefined && newPassword === currentPassword) ||
        (await bcrypt.compare(newPassword, account.passwordHash))
      ) {
        return {
          status: 400,
          code: "PASSWORD_REUSED",
          message:
            "يجب أن تختلف كلمة المرور الجديدة عن الحالية / New password must be different from the current password",
        };
      }
      const defaultPassword = configuredDefaultPortalPassword();
      if (defaultPassword && newPassword === defaultPassword) {
        return {
          status: 400,
          code: "PASSWORD_IS_DEFAULT",
          message:
            "لا يمكن استخدام كلمة المرور الافتراضية / The default password cannot be used",
        };
      }

      const newHash = await bcrypt.hash(newPassword, 12);
      await tenantDb
        .update(profilePortalAccountsTable)
        .set({
          passwordHash: newHash,
          mustChangePassword: false,
          failedAttempts: 0,
          lockedUntil: null,
          passwordChangedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(profilePortalAccountsTable.id, account.id));

      const [profile] = await tenantDb
        .select()
        .from(profilesTable)
        .where(eq(profilesTable.profileId, sess.profileId))
        .limit(1);
      return { profile };
    });

    if (result.status) {
      res.status(result.status).json({
        success: false,
        ...(result.code ? { code: result.code } : {}),
        message: result.message,
      });
      return;
    }

    syncSessionPasswordFlag(req, false);

    if (result.profile) {
      await logActivity({
        req,
        propertyId: sess.propertyId,
        username: sess.profileId,
        userRole: "profile",
        action: `تحديث كلمة المرور لأول مرة - ${result.profile.firstName} ${result.profile.lastName}`,
        actionType: "UPDATE",
        module: "profiles",
        entityType: "profile",
        entityId: result.profile.id,
      });
    }

    res.json({ success: true, message: "Password updated successfully" });
  },
);

router.post("/logout", async (req, res): Promise<void> => {
  const sess = portalSession(req);
  if (sess) {
    try {
      await logActivity({
        req,
        propertyId: sess.propertyId,
        username: sess.profileId,
        userRole: "profile",
        action: `تسجيل الخروج - ${sess.fullName}`,
        actionType: "LOGOUT",
        module: "profiles",
        entityType: "profile",
        entityId: sess.profileDbId,
      });
    } catch {
      /* log failure is non-critical */
    }
  }
  req.session.destroy(() => {
    // Clear the correct session cookie name (app.ts:308 sets `name: "sunrise.sid"`)
    res.clearCookie("sunrise.sid");
    res.json({ success: true, message: "Logged out" });
  });
});

export default router;
