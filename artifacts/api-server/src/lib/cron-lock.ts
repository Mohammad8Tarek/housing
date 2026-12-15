import { pool } from "@workspace/db";
import { logger } from "./logger.js";

/**
 * Scheduled jobs run in every API instance. When Railway runs more than one,
 * each job would fire once per instance at the same minute (double emails,
 * double escalations). runExclusive() lets only one instance run a job per
 * tick: it takes a Postgres advisory lock named after the job and skips the
 * tick when another instance already holds it.
 *
 * The lock is a transaction-level lock (pg_try_advisory_xact_lock) on a
 * connection kept in an open transaction while the job runs. That works the
 * same behind a transaction-mode pooler (Supabase/pgbouncer), where a
 * session-level lock could be taken on one backend and never released. If
 * the connection drops, Postgres frees the lock by itself.
 *
 * The lock is held for at least MIN_HOLD_MS even when the job is quick, so an
 * instance whose clock (or timer) fires a few seconds later still finds it
 * taken instead of running the job a second time. Every job using this runs
 * at most every 5 minutes, so the hold never delays the next tick.
 *
 * Fails open: if the database can't be asked, the job runs as it did before.
 */
const connectClient = () => pool.connect();
type Client = Awaited<ReturnType<typeof connectClient>>;

export const CRON_LOCK_NAMESPACE = 731_020; // fixed first key: "cron jobs"
export const MIN_HOLD_MS = 30_000;

export async function runExclusive(
  jobName: string,
  job: () => Promise<void>,
  opts: { minHoldMs?: number } = {},
): Promise<void> {
  const minHoldMs = opts.minHoldMs ?? MIN_HOLD_MS;
  let client: Client | null = null;
  let locked = false;
  try {
    const c = await connectClient();
    client = c;
    await c.query("BEGIN");
    const { rows } = await c.query(
      "SELECT pg_try_advisory_xact_lock($1::int, hashtext($2::text)) AS ok",
      [CRON_LOCK_NAMESPACE, jobName],
    );
    locked = rows[0]?.ok === true;
  } catch (err: any) {
    logger.warn(
      { job: jobName, err: err?.message },
      "cron lock unavailable; running the job without it",
    );
    await release(client, true);
    client = null;
    await job();
    return;
  }

  if (!locked) {
    await release(client, false);
    logger.info({ job: jobName }, "cron job skipped: another instance has it");
    return;
  }

  const started = Date.now();
  try {
    await job();
  } finally {
    const wait = minHoldMs - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    await release(client, false);
  }
}

async function release(client: Client | null, broken: boolean): Promise<void> {
  if (!client) return;
  try {
    await client.query("ROLLBACK");
  } catch {
    broken = true;
  }
  // A connection whose state is unknown is dropped, not reused.
  client.release(broken ? true : undefined);
}
