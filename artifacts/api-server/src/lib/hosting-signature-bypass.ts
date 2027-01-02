// Passes a hosting signature by itself when its time runs out.
//
// A hotel sets this per step in Settings > Policies (or someone sets it on one
// request): how long the step may wait, and whether it passes without the
// signer after that. The step is marked "bypassed", never "signed": it carries
// no person and no signature. Then the request moves on as after a signature.
import cron from "node-cron";
import { pool } from "@workspace/db";
import {
  advance,
  announceAdvance,
} from "../routes/hosting-requests/advance.js";
import { logActivity } from "./activity-logger.js";
import { runExclusive } from "./cron-lock.js";
import { refreshRequests } from "./hosting-signers.js";
import { logger } from "./logger.js";
import { broadcastToProperty } from "./websocket.js";

// waiting_since is null on steps from before this existed: they never pass.
const OVERDUE = `
  FROM public.hosting_requests r
  JOIN public.hosting_request_approval_steps s
    ON s.request_id = r.id AND s.step_order = r.current_step_order
 WHERE r.status = 'in_signing' AND s.status = 'pending' AND s.auto_bypass
   AND s.waiting_since + make_interval(mins => s.time_limit_minutes) <= NOW()`;

async function bypassOverdueStep(requestId: number): Promise<boolean> {
  const client = await pool.connect();
  let step: any;
  let nextStepOrder: number | null;
  try {
    await client.query("BEGIN");
    // Signing locks the same row first, so a signature that lands meanwhile
    // wins and this finds nothing overdue.
    await client.query(
      "SELECT id FROM public.hosting_requests WHERE id = $1 FOR UPDATE",
      [requestId],
    );
    const found = await client.query(
      `SELECT r.request_number, r.property_id, s.id AS step_id, s.step_order,
              s.time_limit_minutes,
              COALESCE(s.label_ar, s.role_required) AS label_ar,
              COALESCE(s.label_en, s.role_required) AS label_en
         ${OVERDUE} AND r.id = $1`,
      [requestId],
    );
    step = found.rows[0];
    if (!step) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query(
      `UPDATE public.hosting_request_approval_steps
          SET status = 'bypassed', bypassed_at = NOW() WHERE id = $1`,
      [step.step_id],
    );
    nextStepOrder = await advance(client, requestId, Number(step.step_order));
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const propertyId = Number(step.property_id);
  await logActivity({
    propertyId,
    username: "system",
    userRole: "system",
    action: "HOSTING_REQUEST_STEP_BYPASSED",
    actionType: "UPDATE",
    module: "hosting-requests",
    entityType: "hosting_request",
    entityId: requestId,
    severity: "warning",
    details: `Step ${step.step_order} (${step.label_en}) of ${step.request_number} passed automatically: no signature within ${step.time_limit_minutes} minutes`,
  });
  broadcastToProperty(propertyId, {
    type: "notification",
    module: "notifications",
    action: "created",
    data: {
      title: "Signature passed automatically",
      message: `Request ${step.request_number}: the time for ${step.label_en} to sign ran out, so the step passed without a signature.`,
      titleAr: "توقيع عدّى تلقائي",
      messageAr: `الطلب ${step.request_number}: مدة توقيع ${step.label_ar} خلصت، فالخطوة عدّت من غير توقيع.`,
      entityId: requestId,
    },
  });
  await announceAdvance(
    { id: requestId, requestNumber: step.request_number, propertyId },
    nextStepOrder,
    "system",
  );
  refreshRequests(propertyId);
  return true;
}

/** One pass over every hotel. Returns how many steps passed by themselves. */
export async function bypassOverdueSignatures(): Promise<number> {
  const due = await pool.query(`SELECT r.id ${OVERDUE} ORDER BY r.id`);
  let passed = 0;
  for (const { id } of due.rows) {
    try {
      if (await bypassOverdueStep(id)) passed++;
    } catch (err) {
      logger.error({ err, requestId: id }, "hosting signature bypass failed");
    }
  }
  return passed;
}

/** Every 5 minutes, so a step passes at most 5 minutes after its time. */
export function initHostingSignatureBypassCron(): void {
  cron.schedule("*/5 * * * *", () =>
    runExclusive("hosting-signature-bypass", async () => {
      try {
        const passed = await bypassOverdueSignatures();
        if (passed) logger.info({ passed }, "hosting signatures bypassed");
      } catch (err) {
        logger.error({ err }, "hosting signature bypass failed");
      }
    }),
  );
  logger.info("Hosting signature time limits active (every 5 min)");
}
