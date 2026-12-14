import { profilePortalAccountsTable, withTenant } from "@workspace/db";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { logger } from "./logger.js";

export type PortalAccountSyncResult = {
  profileId: string;
  created: boolean;
  moved?: boolean;
  deactivatedPrevious?: boolean;
  temporaryPassword?: string;
  /**
   * No account existed and none was created because
   * DEFAULT_PROFILE_PORTAL_PASSWORD is not set.
   */
  notConfigured?: boolean;
};

export const DEFAULT_PASSWORD_NOT_CONFIGURED_MESSAGE =
  "DEFAULT_PROFILE_PORTAL_PASSWORD is not set: portal accounts can't be created with a default password";

/**
 * The initial password for newly provisioned portal accounts, from
 * DEFAULT_PROFILE_PORTAL_PASSWORD only (no built-in fallback). Null when unset:
 * account provisioning is then skipped with a logged error; the profile itself
 * is still saved, and an admin can set a password for the resident.
 */
export function configuredDefaultPortalPassword(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = env["DEFAULT_PROFILE_PORTAL_PASSWORD"];
  return value && value.trim() ? value : null;
}

const TEMP_PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/** A random one-time password an admin hands to a resident (no look-alikes). */
export function generateTemporaryPortalPassword(length = 10): string {
  const bytes = randomBytes(length * 2);
  let out = "";
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    // Reject bytes that would bias the modulo.
    const limit = 256 - (256 % TEMP_PASSWORD_ALPHABET.length);
    if (bytes[i] >= limit) continue;
    out += TEMP_PASSWORD_ALPHABET[bytes[i] % TEMP_PASSWORD_ALPHABET.length];
  }
  return out.length === length ? out : generateTemporaryPortalPassword(length);
}

let lastNotConfiguredLog = 0;
function logNotConfigured(profileId: string): void {
  // At most once a minute: bulk imports call this for every row.
  const now = Date.now();
  if (now - lastNotConfiguredLog < 60_000) return;
  lastNotConfiguredLog = now;
  logger.error(
    { profileId },
    `[portal-accounts] ${DEFAULT_PASSWORD_NOT_CONFIGURED_MESSAGE}`,
  );
}

async function accountExists(
  tenantDb: any,
  profileId: string,
): Promise<boolean> {
  const [row] = await tenantDb
    .select({ id: profilePortalAccountsTable.id })
    .from(profilePortalAccountsTable)
    .where(eq(profilePortalAccountsTable.profileId, profileId))
    .limit(1);
  return Boolean(row);
}

function normalizeProfileId(profileId: string | null | undefined): string {
  return String(profileId ?? "").trim();
}

async function createAccount(
  tenantDb: any,
  profileId: string,
): Promise<PortalAccountSyncResult> {
  const temporaryPassword = configuredDefaultPortalPassword();
  if (!temporaryPassword) {
    logNotConfigured(profileId);
    return { profileId, created: false, notConfigured: true };
  }
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  await tenantDb.insert(profilePortalAccountsTable).values({
    profileId,
    passwordHash,
    mustChangePassword: true,
    isActive: true,
    failedAttempts: 0,
    lockedUntil: null,
  } as any);

  return { profileId, created: true, temporaryPassword };
}

export async function ensureProfilePortalAccount(
  propertyId: number,
  profileId: string | null | undefined,
): Promise<PortalAccountSyncResult> {
  const normalizedProfileId = normalizeProfileId(profileId);
  if (!normalizedProfileId) {
    throw new Error("profileId is required to create portal account");
  }

  return await withTenant(propertyId, async (tenantDb) => {
    const temporaryPassword = configuredDefaultPortalPassword();
    if (!temporaryPassword) {
      if (await accountExists(tenantDb, normalizedProfileId)) {
        return { profileId: normalizedProfileId, created: false };
      }
      logNotConfigured(normalizedProfileId);
      return {
        profileId: normalizedProfileId,
        created: false,
        notConfigured: true,
      };
    }
    // Insert and treat a unique violation as "already exists" (no TOCTOU race
    // between a SELECT and the INSERT).
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);

    try {
      await tenantDb.insert(profilePortalAccountsTable).values({
        profileId: normalizedProfileId,
        passwordHash,
        mustChangePassword: true,
        isActive: true,
        failedAttempts: 0,
        lockedUntil: null,
      } as any);
      return {
        profileId: normalizedProfileId,
        created: true,
        temporaryPassword,
      };
    } catch {
      // If insert fails (unique violation), account already exists
      return { profileId: normalizedProfileId, created: false };
    }
  });
}

export async function moveOrEnsureProfilePortalAccount(
  propertyId: number,
  previousProfileId: string | null | undefined,
  nextProfileId: string | null | undefined,
): Promise<PortalAccountSyncResult> {
  const previous = normalizeProfileId(previousProfileId);
  const next = normalizeProfileId(nextProfileId);
  if (!next) {
    throw new Error("profileId is required to create portal account");
  }
  if (!previous || previous === next) {
    return await ensureProfilePortalAccount(propertyId, next);
  }

  return await withTenant(propertyId, async (tenantDb) => {
    const [nextAccount] = await tenantDb
      .select({ id: profilePortalAccountsTable.id })
      .from(profilePortalAccountsTable)
      .where(eq(profilePortalAccountsTable.profileId, next))
      .limit(1);

    const [previousAccount] = await tenantDb
      .select({ id: profilePortalAccountsTable.id })
      .from(profilePortalAccountsTable)
      .where(eq(profilePortalAccountsTable.profileId, previous))
      .limit(1);

    if (nextAccount) {
      if (previousAccount) {
        await tenantDb
          .update(profilePortalAccountsTable)
          .set({ isActive: false, updatedAt: new Date() })
          .where(eq(profilePortalAccountsTable.id, previousAccount.id));
      }
      return {
        profileId: next,
        created: false,
        deactivatedPrevious: Boolean(previousAccount),
      };
    }

    if (previousAccount) {
      await tenantDb
        .update(profilePortalAccountsTable)
        .set({ profileId: next, updatedAt: new Date() })
        .where(eq(profilePortalAccountsTable.id, previousAccount.id));
      return { profileId: next, created: false, moved: true };
    }

    return await createAccount(tenantDb, next);
  });
}
