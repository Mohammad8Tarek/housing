// What happens once a step of a hosting request is behind it, whether a person
// signed it or it passed by itself when its time ran out.
import { pool } from "@workspace/db";
import { notify, pendingStep } from "../../lib/hosting-signers.js";
import { sendWhatsAppMessageSafe } from "../../lib/whatsapp/send.js";
import {
  createGuestHosting,
  type GuestHostingResult,
} from "./guest-hosting.js";

/**
 * Move the request past `stepOrder`, in the caller's transaction: to the next
 * step, whose time starts now, or to approved after the last one (null).
 */
export async function advance(
  client: any,
  requestId: number,
  stepOrder: number,
): Promise<number | null> {
  const next = await client.query(
    `UPDATE public.hosting_request_approval_steps SET waiting_since = NOW()
      WHERE id = (SELECT id FROM public.hosting_request_approval_steps
                   WHERE request_id = $1 AND step_order > $2
                   ORDER BY step_order LIMIT 1)
      RETURNING step_order`,
    [requestId, stepOrder],
  );
  if (next.rows.length === 0) {
    await client.query(
      "UPDATE public.hosting_requests SET status = 'approved', updated_at = NOW() WHERE id = $1",
      [requestId],
    );
    return null;
  }
  const nextStepOrder = Number(next.rows[0].step_order);
  await client.query(
    "UPDATE public.hosting_requests SET current_step_order = $1, updated_at = NOW() WHERE id = $2",
    [nextStepOrder, requestId],
  );
  return nextStepOrder;
}

/**
 * After that is committed: tell whoever signs next, or, when there is nobody
 * left, list the request for housing and tell the person who submitted it.
 */
export async function announceAdvance(
  request: { id: number; requestNumber: string; propertyId: number },
  nextStepOrder: number | null,
  by: string,
): Promise<{
  waitingWithNoSigner: { labelAr: string; labelEn: string } | null;
  guestHosting: GuestHostingResult | null;
}> {
  const { id: requestId, requestNumber, propertyId } = request;
  let waitingWithNoSigner: { labelAr: string; labelEn: string } | null = null;
  let guestHosting: GuestHostingResult | null = null;

  if (nextStepOrder) {
    // Tell whoever signs next.
    const step = await pendingStep(requestId);
    if (step) {
      if (step.signers.length === 0)
        waitingWithNoSigner = {
          labelAr: step.labelAr,
          labelEn: step.labelEn,
        };
      notify(
        step.signers.map((u) => u.id),
        requestId,
        {
          title: "Pending your signature",
          message: `Request ${requestNumber} is waiting for your approval as ${step.labelEn}.`,
          titleAr: "في انتظار توقيعك",
          messageAr: `الطلب ${requestNumber} ينتظر توقيعك كـ ${step.labelAr}.`,
        },
      );
      for (const signer of step.signers) {
        // Best-effort WhatsApp ping. sendWhatsAppMessageSafe is defensive
        // (no provider / opted-out / duplicate / bad number all return a
        // reason instead of throwing) and never blocks the response.
        if (!signer.phone) continue;
        void sendWhatsAppMessageSafe(
          propertyId,
          String(signer.phone),
          `طلب زيارة عائلية ${requestNumber} ينتظر توقيعك كـ ${step.labelAr}.\nFamily visit request ${requestNumber} is awaiting your approval as ${step.labelEn}.`,
          "HOSTING_APPROVAL",
          signer.username,
        ).catch(() => {});
      }
    }
  } else {
    // No next step → the request is now fully APPROVED: put it on the
    // visit hotel's Guest Hosting page, however many steps the policy has.
    guestHosting = await createGuestHosting(requestId, by);
    // Tell the person who submitted it, in-app and (best-effort) over
    // WhatsApp.
    try {
      const reqRow = await pool.query(
        `SELECT u.id, u.username, u.phone, hr.profile_name
           FROM public.hosting_requests hr
           LEFT JOIN public.users u ON u.id = hr.requester_user_id
          WHERE hr.id = $1`,
        [requestId],
      );
      const r = reqRow.rows[0];
      if (r?.id) {
        notify([r.id], requestId, {
          title: "Hosting request approved",
          message: `Family visit request ${requestNumber} has been fully approved.`,
          titleAr: "تمت الموافقة على طلب الاستضافة",
          messageAr: `تمت الموافقة النهائية على طلب الزيارة ${requestNumber}.`,
        });
      }
      if (r?.phone) {
        void sendWhatsAppMessageSafe(
          propertyId,
          String(r.phone),
          `تمت الموافقة على طلب استضافتك ${requestNumber} للموظف ${r.profile_name}.\nYour hosting request ${requestNumber} for ${r.profile_name} has been approved.`,
          "HOSTING_APPROVED",
          r.username,
        ).catch(() => {});
      }
    } catch {
      // Notifying the requester must never fail the approval itself.
    }
  }
  return { waitingWithNoSigner, guestHosting };
}
