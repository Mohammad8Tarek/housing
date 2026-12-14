/**
 * gate-secret-store.ts — provides the gate pass signing secret when the
 * GATE_SECRET env var is not set, so gate passes work with no manual setup.
 *
 * Resolution order (first hit wins, then cached for the process):
 *   1. GATE_SECRET env var (operator override).
 *   2. A secret stored in public.app_config under key "gate_secret".
 *   3. Generate a fresh 32-byte random secret, persist it once, and use it.
 *
 * Like the VAPID pair (vapid-config.ts), the stored secret is generated only
 * when nothing exists and inserted with ON CONFLICT DO NOTHING, so concurrent
 * instances converge on one secret and issued passes keep verifying across
 * restarts and redeploys. app_config is server-only and is left out of
 * property backups. The secret itself is never logged.
 */
import crypto from "node:crypto";
import { db, appConfigTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";
import { getGateSecret, setStoredGateSecret } from "./gate-pass-signature.js";

const CONFIG_KEY = "gate_secret";

let inflight: Promise<string | null> | null = null;

async function readStored(): Promise<string | null> {
  const [row] = await db
    .select()
    .from(appConfigTable)
    .where(eq(appConfigTable.key, CONFIG_KEY))
    .limit(1);
  const secret = (row?.value as any)?.secret;
  return typeof secret === "string" && secret.trim() ? secret.trim() : null;
}

async function provision(): Promise<string | null> {
  try {
    let secret = await readStored();
    if (!secret) {
      await db
        .insert(appConfigTable)
        .values({
          key: CONFIG_KEY,
          value: { secret: crypto.randomBytes(32).toString("hex") },
        })
        .onConflictDoNothing();
      secret = await readStored();
      if (secret) {
        logger.info(
          "[Gate] provisioned a gate pass signing secret (stored in public.app_config)",
        );
      }
    }
    if (!secret) return null;
    setStoredGateSecret(secret);
    return secret;
  } catch (err: any) {
    logger.error(
      { err: err?.message },
      "[Gate] could not load the gate pass signing secret from the database",
    );
    return null;
  }
}

/**
 * The gate signing secret: GATE_SECRET when set, otherwise the database-stored
 * one (created on first use). Null only when the database is unreachable and
 * GATE_SECRET is unset in production.
 */
export async function ensureGateSecret(): Promise<string | null> {
  if (process.env["GATE_SECRET"]?.trim()) return getGateSecret();
  inflight ??= provision().finally(() => {
    inflight = null;
  });
  const stored = await inflight;
  return stored ?? getGateSecret();
}
