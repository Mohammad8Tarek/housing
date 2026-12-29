import { sendWhatsAppMessageSafe } from "../../lib/whatsapp/send.js";
import { notify, type PendingStep } from "../../lib/hosting-signers.js";

/**
 * Tell everyone who can sign `step` that a new or resent request waits for
 * them, in-app and (best-effort) over WhatsApp. Returns the step's labels when
 * nobody holds the post, for the page to warn about, otherwise null.
 */
export function tellSigners(
  step: PendingStep,
  request: {
    requestId: number;
    requestNumber: string;
    propertyId: number;
    titleEn: string;
    titleAr: string;
  },
): { labelAr: string; labelEn: string } | null {
  const { requestId, requestNumber, propertyId, titleEn, titleAr } = request;
  notify(
    step.signers.map((u) => u.id),
    requestId,
    {
      title: titleEn,
      message: `Request ${requestNumber} is waiting for your approval as ${step.labelEn}.`,
      titleAr,
      messageAr: `الطلب ${requestNumber} ينتظر موافقتك كـ ${step.labelAr}.`,
    },
  );
  for (const signer of step.signers) {
    // A safe no-op when the provider is off, or the number is missing or
    // opted out.
    if (!signer.phone) continue;
    void sendWhatsAppMessageSafe(
      propertyId,
      String(signer.phone),
      `${titleAr} ${requestNumber} ينتظر موافقتك كـ ${step.labelAr}.\n${titleEn} ${requestNumber} awaits your approval as ${step.labelEn}.`,
      "HOSTING_APPROVAL",
      signer.username,
    ).catch(() => {});
  }
  return step.signers.length === 0
    ? { labelAr: step.labelAr, labelEn: step.labelEn }
    : null;
}
