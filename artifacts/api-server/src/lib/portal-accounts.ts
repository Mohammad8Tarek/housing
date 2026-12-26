import {
  profilePortalAccountsTable,
  profilesTable,
  withTenant,
} from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";

export type PortalAccountSyncResult = {
  profileId: string;
  created: boolean;
  moved?: boolean;
  deactivatedPrevious?: boolean;
  temporaryPassword?: string;
};

/**
 * The built-in starting password for new portal accounts, kept by the owner's
 * choice. Every account created with it has mustChangePassword set, so the
 * resident has to replace it at the first sign-in, and it can't be chosen as
 * the new password.
 */
export const BUILT_IN_DEFAULT_PORTAL_PASSWORD = "1234";

/**
 * The initial password for newly provisioned portal accounts:
 * DEFAULT_PROFILE_PORTAL_PASSWORD when it is set (an optional override),
 * otherwise the built-in default.
 */
export function configuredDefaultPortalPassword(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env["DEFAULT_PROFILE_PORTAL_PASSWORD"];
  return value && value.trim() ? value : BUILT_IN_DEFAULT_PORTAL_PASSWORD;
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

function normalizeProfileId(profileId: string | null | undefined): string {
  return String(profileId ?? "").trim();
}

async function createAccount(
  tenantDb: any,
  profileId: string,
): Promise<PortalAccountSyncResult> {
  const temporaryPassword = configuredDefaultPortalPassword();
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

/** One hotel's profile of a person (`profileId` is the profile row id). */
export interface HotelProfile {
  propertyId: number;
  profileId: number;
}

const accountOf = async (tenantDb: any, staffCode: string) => {
  const [account] = await tenantDb
    .select()
    .from(profilePortalAccountsTable)
    .where(eq(profilePortalAccountsTable.profileId, staffCode))
    .orderBy(desc(profilePortalAccountsTable.id))
    .limit(1);
  return account ?? null;
};

const staffCodeOf = async (tenantDb: any, profileRowId: number) => {
  const [profile] = await tenantDb
    .select({ code: profilesTable.profileId })
    .from(profilesTable)
    .where(eq(profilesTable.id, profileRowId))
    .limit(1);
  return normalizeProfileId(profile?.code);
};

/**
 * After a move between hotels: the resident's portal account goes with them,
 * password included, so they sign in as before and land in the new hotel.
 *
 * An account switched off in the hotel they came from is not carried, so a
 * move never gives portal access back. With `closeSource` the old hotel's
 * account is switched off once the new one is in place.
 *
 * Returns whether an account was carried over.
 */
export async function carryPortalAccountToHotel(
  from: HotelProfile,
  to: HotelProfile,
  { closeSource }: { closeSource: boolean },
): Promise<boolean> {
  if (from.propertyId === to.propertyId) return false;

  const source = await withTenant(from.propertyId, async (tenantDb) => {
    const code = await staffCodeOf(tenantDb, from.profileId);
    return code ? accountOf(tenantDb, code) : null;
  });
  if (!source?.isActive) return false;

  const carried = await withTenant(to.propertyId, async (tenantDb) => {
    const code = await staffCodeOf(tenantDb, to.profileId);
    if (!code) return false;
    const values = {
      passwordHash: source.passwordHash,
      mustChangePassword: source.mustChangePassword,
      resetRequired: source.resetRequired,
      passwordChangedAt: source.passwordChangedAt,
      // A lockout follows the person too.
      failedAttempts: source.failedAttempts,
      lockedUntil: source.lockedUntil,
      isActive: true,
      updatedAt: new Date(),
    };
    const existing = await accountOf(tenantDb, code);
    if (existing) {
      await tenantDb
        .update(profilePortalAccountsTable)
        .set(values)
        .where(eq(profilePortalAccountsTable.id, existing.id));
    } else {
      await tenantDb
        .insert(profilePortalAccountsTable)
        .values({ ...values, profileId: code });
    }
    return true;
  });
  if (!carried || !closeSource) return carried;

  await withTenant(from.propertyId, (tenantDb) =>
    tenantDb
      .update(profilePortalAccountsTable)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(profilePortalAccountsTable.id, source.id)),
  );
  return true;
}
