import { Router } from "express";
import { pool } from "@workspace/db";
import { logActivity } from "../../lib/activity-logger.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { logger } from "../../lib/logger.js";
import { requirePermission } from "../../middlewares/permissions.js";
import {
  STEP_ROLES,
  SignBody,
  RejectBody,
  RebackBody,
  su,
  resolveRequestId,
  canAccessProperty,
  userMatchesApprovalRole,
  hasAlreadyActedOnRequest,
  getRequestWithSteps,
} from "./shared.js";
import { validate } from "../../middlewares/validate.js";
import { RequestRefParams } from "../../validation/schemas.js";
import { sendWhatsAppMessageSafe } from "../../lib/whatsapp/send.js";
import {
  notify,
  pendingStep,
  refreshRequests,
} from "../../lib/hosting-signers.js";
import {
  createGuestHosting,
  type GuestHostingResult,
} from "./guest-hosting.js";

const router: Router = Router();

// POST /api/hosting-requests/:id/sign — Sign current step
router.post(
  "/hosting-requests/:id/sign",
  requirePermission("hosting_requests", "approve"),
  validate({ params: RequestRefParams }),
  async (req, res): Promise<void> => {
    const user = su(req);
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      if (!requestId) {
        res.status(404).json({ success: false, message: "Request not found" });
        return;
      }

      const parsed = SignBody.safeParse(req.body);
      const comment = parsed.success ? parsed.data.comment : undefined;

      // Transaction with row lock
      const client = await pool.connect();
      let committed = false;
      let request;
      let stepOrder;
      let requiredRole;
      let nextStepOrder = null;
      try {
        await client.query("BEGIN");

        // Lock the request row
        const lockRes = await client.query(
          `SELECT id, status, current_step_order, request_number, property_id
             FROM public.hosting_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        if (lockRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res
            .status(404)
            .json({ success: false, message: "Request not found" });
          return;
        }
        if (
          !canAccessProperty(
            lockRes.rows[0].property_id,
            user.propertyIds,
            user.isSystemAdmin,
          )
        ) {
          await client.query("ROLLBACK");
          res
            .status(403)
            .json({ success: false, message: "Cross-tenant access denied" });
          return;
        }

        request = lockRes.rows[0];

        if (request.status !== "in_signing") {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message: "Request is not in signing status",
          });
          return;
        }

        stepOrder = request.current_step_order;

        // Check step exists, is pending, and get its required role
        const stepRes = await client.query(
          "SELECT id, status, role_required, label_ar, label_en FROM public.hosting_request_approval_steps WHERE request_id = $1 AND step_order = $2",
          [requestId, stepOrder],
        );
        if (stepRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res
            .status(400)
            .json({ success: false, message: "Approval step not found" });
          return;
        }
        if (stepRes.rows[0].status !== "pending") {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message: "This step has already been signed",
          });
          return;
        }

        requiredRole = stepRes.rows[0].role_required;

        const hasRole = userMatchesApprovalRole(user, requiredRole);
        if (!hasRole) {
          logger.warn(
            {
              userId: user.userId,
              jobTitle: user.jobTitle,
              roles: user.roles,
              requiredRole,
            },
            "Permission denied for signing family visit request",
          );
          await client.query("ROLLBACK");
          res.status(403).json({
            success: false,
            message: `Only ${requiredRole} can sign this step`,
          });
          return;
        }

        // Check user has a saved signature
        const sigRes = await client.query(
          "SELECT signature_image_url FROM public.user_signatures WHERE user_id = $1",
          [user.userId],
        );
        if (sigRes.rows.length === 0 || !sigRes.rows[0]?.signature_image_url) {
          await client.query("ROLLBACK");

          await logActivity({
            req,
            propertyId: user.propertyId ?? 0,
            username: user.username,
            userId: user.userId,
            userRole: user.userRole,
            action: "HOSTING_REQUEST_SIGN_FAILED_NO_SIGNATURE",
            actionType: "WARNING",
            module: "hosting-requests",
            entityType: "hosting_request",
            entityId: requestId,
            severity: "warning",
            details: `Sign attempt blocked: user has no saved signature for step ${stepOrder}`,
          });

          res.status(400).json({
            success: false,
            message:
              "Upload your signature in Settings before signing requests",
          });
          return;
        }
        const signatureUrl = sigRes.rows[0].signature_image_url;

        if (await hasAlreadyActedOnRequest(client, requestId, user.userId)) {
          await client.query("ROLLBACK");
          res.status(409).json({
            success: false,
            message: "This user has already approved a step for this request",
          });
          return;
        }

        // Mark step as signed
        await client.query(
          `UPDATE public.hosting_request_approval_steps
         SET status = 'signed', signed_by_user_id = $1, signed_at = NOW(),
             signature_image_url_snapshot = $2, comment = $3
         WHERE id = $4`,
          [user.userId, signatureUrl, comment ?? null, stepRes.rows[0].id],
        );

        // Check if there is a next step
        const nextStepRes = await client.query(
          "SELECT step_order, role_required, label_ar, label_en FROM public.hosting_request_approval_steps WHERE request_id = $1 AND step_order > $2 ORDER BY step_order ASC LIMIT 1",
          [requestId, stepOrder],
        );

        if (nextStepRes.rows.length === 0) {
          // Final step — mark request approved
          await client.query(
            "UPDATE public.hosting_requests SET status = 'approved', updated_at = NOW() WHERE id = $1",
            [requestId],
          );
        } else {
          // Move to next step
          nextStepOrder = nextStepRes.rows[0].step_order;
          await client.query(
            "UPDATE public.hosting_requests SET current_step_order = $1, updated_at = NOW() WHERE id = $2",
            [nextStepOrder, requestId],
          );
        }

        await client.query("COMMIT");
        committed = true;
      } catch (txErr: unknown) {
        if (!committed) await client.query("ROLLBACK").catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Post-commit operations
      await logActivity({
        req,
        propertyId: user.propertyId ?? 0,
        username: user.username,
        userId: user.userId,
        userRole: user.userRole,
        action: "HOSTING_REQUEST_SIGNED",
        actionType: "UPDATE",
        module: "hosting-requests",
        entityType: "hosting_request",
        entityId: requestId,
        severity: "info",
        details: `Step ${stepOrder} (${requiredRole}) signed with stored signature`,
      });

      // Use the request's own property_id for broadcast — supports cross-property requests
      const requestPropertyId = request.property_id ?? user.propertyId;

      // Broadcast signed notification to all users in that property
      broadcastToProperty(requestPropertyId, {
        type: "notification",
        module: "notifications",
        action: "created",
        data: {
          title: "Family visit request updated",
          message: `Request ${request.request_number} signed by ${user.username}`,
          titleAr: "تم تحديث طلب الزيارة العائلية",
          messageAr: `تم توقيع الطلب ${request.request_number} بواسطة ${user.username}`,
          entityId: requestId,
        },
      });

      let waitingWithNoSigner: { labelAr: string; labelEn: string } | null =
        null;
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
              message: `Request ${request.request_number} is waiting for your approval as ${step.labelEn}.`,
              titleAr: "في انتظار توقيعك",
              messageAr: `الطلب ${request.request_number} ينتظر توقيعك كـ ${step.labelAr}.`,
            },
          );
          for (const signer of step.signers) {
            // Best-effort WhatsApp ping. sendWhatsAppMessageSafe is defensive
            // (no provider / opted-out / duplicate / bad number all return a
            // reason instead of throwing) and never blocks the response.
            if (!signer.phone) continue;
            void sendWhatsAppMessageSafe(
              requestPropertyId,
              String(signer.phone),
              `طلب زيارة عائلية ${request.request_number} ينتظر توقيعك كـ ${step.labelAr}.\nFamily visit request ${request.request_number} is awaiting your approval as ${step.labelEn}.`,
              "HOSTING_APPROVAL",
              signer.username,
            ).catch(() => {});
          }
        }
      } else {
        // No next step → the request is now fully APPROVED: put it on the
        // visit hotel's Guest Hosting page, however many steps the policy has.
        guestHosting = await createGuestHosting(
          requestId,
          user.username || String(user.userId),
        );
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
              message: `Family visit request ${request.request_number} has been fully approved.`,
              titleAr: "تمت الموافقة على طلب الاستضافة",
              messageAr: `تمت الموافقة النهائية على طلب الزيارة ${request.request_number}.`,
            });
          }
          if (r?.phone) {
            void sendWhatsAppMessageSafe(
              requestPropertyId,
              String(r.phone),
              `تمت الموافقة على طلب استضافتك ${request.request_number} للموظف ${r.profile_name}.\nYour hosting request ${request.request_number} for ${r.profile_name} has been approved.`,
              "HOSTING_APPROVED",
              r.username,
            ).catch(() => {});
          }
        } catch {
          // Notifying the requester must never fail the approval itself.
        }
      }
      refreshRequests(requestPropertyId);

      const updated = await getRequestWithSteps(
        requestId,
        user.propertyIds,
        user.isSystemAdmin,
      );
      res.json({
        success: true,
        data: updated,
        waitingWithNoSigner,
        guestHosting,
      });
    } catch (err: unknown) {
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    }
  },
);

// POST /api/hosting-requests/:id/reject — Reject request
router.post(
  "/hosting-requests/:id/reject",
  requirePermission("hosting_requests", "approve"),
  validate({ params: RequestRefParams }),
  async (req, res): Promise<void> => {
    const user = su(req);
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      if (!requestId) {
        res.status(404).json({ success: false, message: "Request not found" });
        return;
      }

      const parsed = RejectBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Rejection reason is required",
        });
        return;
      }

      const { reason } = parsed.data;

      const client = await pool.connect();
      let committed = false;
      let request;
      let stepOrder;
      let requiredRole;
      try {
        await client.query("BEGIN");

        const lockRes = await client.query(
          "SELECT id, status, current_step_order, property_id FROM public.hosting_requests WHERE id = $1 FOR UPDATE",
          [requestId],
        );
        if (lockRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res
            .status(404)
            .json({ success: false, message: "Request not found" });
          return;
        }
        if (
          !canAccessProperty(
            lockRes.rows[0].property_id,
            user.propertyIds,
            user.isSystemAdmin,
          )
        ) {
          await client.query("ROLLBACK");
          res
            .status(403)
            .json({ success: false, message: "Cross-tenant access denied" });
          return;
        }

        request = lockRes.rows[0];

        if (request.status !== "in_signing") {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message: "Request is not in signing status",
          });
          return;
        }

        stepOrder = request.current_step_order;
        const currentStepRes = await client.query(
          "SELECT role_required FROM public.hosting_request_approval_steps WHERE request_id = $1 AND step_order = $2",
          [requestId, stepOrder],
        );
        requiredRole =
          currentStepRes.rows[0]?.role_required ||
          STEP_ROLES[stepOrder] ||
          "admin";

        const hasRole = userMatchesApprovalRole(user, requiredRole);
        if (!hasRole) {
          await client.query("ROLLBACK");
          res.status(403).json({
            success: false,
            message: `Only ${requiredRole} can reject this request`,
          });
          return;
        }

        if (await hasAlreadyActedOnRequest(client, requestId, user.userId)) {
          await client.query("ROLLBACK");
          res.status(409).json({
            success: false,
            message: "This user has already acted on this request",
          });
          return;
        }

        // Update request status
        await client.query(
          `UPDATE public.hosting_requests
         SET status = 'rejected', rejected_at_step = $1, rejection_reason = $2, updated_at = NOW()
         WHERE id = $3`,
          [stepOrder, reason, requestId],
        );

        // Mark current step as rejected
        await client.query(
          `UPDATE public.hosting_request_approval_steps
         SET status = 'rejected', signed_by_user_id = $1, signed_at = NOW(), comment = $2
         WHERE request_id = $3 AND step_order = $4`,
          [user.userId, reason, requestId, stepOrder],
        );

        await client.query("COMMIT");
        committed = true;
      } catch (txErr: unknown) {
        if (!committed) await client.query("ROLLBACK").catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Post-commit operations
      await logActivity({
        req,
        propertyId: user.propertyId ?? 0,
        username: user.username,
        userId: user.userId,
        userRole: user.userRole,
        action: "HOSTING_REQUEST_REJECTED",
        actionType: "UPDATE",
        module: "hosting-requests",
        entityType: "hosting_request",
        entityId: requestId,
        details: `Step ${stepOrder} (${requiredRole}) rejected: ${reason}`,
      });

      try {
        const info = await pool.query(
          "SELECT request_number, requester_user_id FROM public.hosting_requests WHERE id = $1",
          [requestId],
        );
        const { request_number: number, requester_user_id: requesterId } =
          info.rows[0] ?? {};
        if (requesterId) {
          notify([requesterId], requestId, {
            title: "Hosting request rejected",
            message: `Family visit request ${number} was rejected: ${reason}`,
            titleAr: "تم رفض طلب الاستضافة",
            messageAr: `تم رفض طلب الزيارة ${number}: ${reason}`,
          });
        }
      } catch {
        // Notifying the requester must never fail the rejection itself.
      }
      refreshRequests(request.property_id);

      const updated = await getRequestWithSteps(
        requestId,
        user.propertyIds,
        user.isSystemAdmin,
      );
      res.json({ success: true, data: updated });
    } catch (err: unknown) {
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    }
  },
);

// POST /api/hosting-requests/:id/reback - Reback request
router.post(
  "/hosting-requests/:id/reback",
  requirePermission("hosting_requests", "edit"),
  validate({ params: RequestRefParams }),
  async (req, res): Promise<void> => {
    const user = su(req);
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      if (!requestId) {
        res.status(404).json({ success: false, message: "Request not found" });
        return;
      }

      const parsed = RebackBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: "Reback reason is required",
        });
        return;
      }

      const { reason } = parsed.data;

      const client = await pool.connect();
      let committed = false;
      let request;
      let stepOrder;
      let requiredRole;
      try {
        await client.query("BEGIN");

        const lockRes = await client.query(
          "SELECT id, status, current_step_order, property_id FROM public.hosting_requests WHERE id = $1 FOR UPDATE",
          [requestId],
        );
        if (lockRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res
            .status(404)
            .json({ success: false, message: "Request not found" });
          return;
        }
        if (
          !canAccessProperty(
            lockRes.rows[0].property_id,
            user.propertyIds,
            user.isSystemAdmin,
          )
        ) {
          await client.query("ROLLBACK");
          res
            .status(403)
            .json({ success: false, message: "Cross-tenant access denied" });
          return;
        }

        request = lockRes.rows[0];

        if (request.status !== "in_signing") {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message: "Request is not in signing status",
          });
          return;
        }

        stepOrder = request.current_step_order;

        const stepRes = await client.query(
          "SELECT id, role_required FROM public.hosting_request_approval_steps WHERE request_id = $1 AND step_order = $2",
          [requestId, stepOrder],
        );
        if (stepRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message: "Current approval step not found",
          });
          return;
        }

        requiredRole = stepRes.rows[0].role_required;
        const hasRole = userMatchesApprovalRole(user, requiredRole);
        if (!hasRole) {
          await client.query("ROLLBACK");
          res.status(403).json({
            success: false,
            message: `Only ${requiredRole} can reback this request`,
          });
          return;
        }

        if (await hasAlreadyActedOnRequest(client, requestId, user.userId)) {
          await client.query("ROLLBACK");
          res.status(409).json({
            success: false,
            message: "This user has already acted on this request",
          });
          return;
        }

        if (stepOrder > 1) {
          const prevStepOrder = stepOrder - 1;
          await client.query(
            `UPDATE public.hosting_requests
           SET current_step_order = $1, rejected_at_step = $2, rejection_reason = $3, updated_at = NOW()
           WHERE id = $4`,
            [prevStepOrder, stepOrder, reason, requestId],
          );

          await client.query(
            `UPDATE public.hosting_request_approval_steps
           SET status = 'pending', signed_by_user_id = NULL, signed_at = NULL, signature_image_url_snapshot = NULL, comment = NULL
           WHERE request_id = $1 AND step_order = $2`,
            [requestId, prevStepOrder],
          );
        } else {
          await client.query(
            `UPDATE public.hosting_requests
           SET status = 'returned', rejected_at_step = $1, rejection_reason = $2, updated_at = NOW()
           WHERE id = $3`,
            [stepOrder, reason, requestId],
          );

          await client.query(
            `UPDATE public.hosting_request_approval_steps
           SET status = 'returned', signed_by_user_id = $1, signed_at = NOW(), comment = $2
           WHERE request_id = $3 AND step_order = $4`,
            [user.userId, reason, requestId, stepOrder],
          );
        }

        await client.query("COMMIT");
        committed = true;
      } catch (txErr: unknown) {
        if (!committed) await client.query("ROLLBACK").catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Post-commit operations
      await logActivity({
        req,
        propertyId: user.propertyId ?? 0,
        username: user.username,
        userId: user.userId,
        userRole: user.userRole,
        action: "HOSTING_REQUEST_REBACKED",
        actionType: "UPDATE",
        module: "hosting-requests",
        entityType: "hosting_request",
        entityId: requestId,
        details: `Step ${stepOrder} (${requiredRole}) rebacked: ${reason}`,
      });

      // Notify whoever the request was handed back to — the requester when it
      // was returned from step 1, otherwise the previous-step approver who now
      // has to sign again — in-app and (best-effort) over WhatsApp.
      try {
        const rebackPropertyId = request.property_id ?? user.propertyId;
        const info = await pool.query(
          `SELECT hr.request_number, u.id AS requester_id, u.username AS requester_name, u.phone AS requester_phone
             FROM public.hosting_requests hr
             LEFT JOIN public.users u ON u.id = hr.requester_user_id
            WHERE hr.id = $1`,
          [requestId],
        );
        const reqNumber = info.rows[0]?.request_number || `#${requestId}`;
        const targets: { id?: number; username?: string; phone?: string }[] =
          [];

        if (stepOrder > 1) {
          // Returned one step back → the previous approver must re-sign.
          const step = await pendingStep(requestId);
          for (const u of step?.signers ?? [])
            targets.push({
              id: u.id,
              username: u.username,
              phone: u.phone ?? undefined,
            });
        } else if (info.rows[0]?.requester_id) {
          // Returned to the requester.
          targets.push({
            id: info.rows[0].requester_id,
            username: info.rows[0].requester_name,
            phone: info.rows[0].requester_phone,
          });
        }

        for (const t of targets) {
          if (t.id) {
            notify([t.id], requestId, {
              title: "Hosting request returned",
              message: `Family visit request ${reqNumber} was returned: ${reason}`,
              titleAr: "تم إرجاع طلب الاستضافة",
              messageAr: `تم إرجاع طلب الزيارة ${reqNumber}: ${reason}`,
            });
          }
          if (t.phone) {
            void sendWhatsAppMessageSafe(
              rebackPropertyId,
              String(t.phone),
              `تم إرجاع طلب الزيارة ${reqNumber} لمراجعته.\nالسبب: ${reason}\nFamily visit request ${reqNumber} was returned. Reason: ${reason}`,
              "HOSTING_REBACKED",
              t.username,
            ).catch(() => {});
          }
        }
      } catch {
        // Notification failures must never fail the reback itself.
      }
      refreshRequests(request.property_id);

      const updated = await getRequestWithSteps(
        requestId,
        user.propertyIds,
        user.isSystemAdmin,
      );
      res.json({ success: true, data: updated });
    } catch (err: unknown) {
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    }
  },
);

export default router;
