import { Router } from "express";
import type { z } from "zod";
import { pool } from "@workspace/db";
import { logActivity } from "../../lib/activity-logger.js";
import {
  approvalRoleKey,
  pendingStep,
  refreshRequests,
} from "../../lib/hosting-signers.js";
import { logger } from "../../lib/logger.js";
import { requirePermission } from "../../middlewares/permissions.js";
import { validate } from "../../middlewares/validate.js";
import {
  RequestRefParams,
  SigningRouteBody,
} from "../../validation/schemas.js";
import {
  canAccessProperty,
  getRequestWithSteps,
  resolveRequestId,
  stepTiming,
  su,
} from "./shared.js";
import { tellSigners } from "./tell-signers.js";

const router: Router = Router();

interface RouteStep {
  stepOrder: number;
  roleRequired: string;
  labelAr: string;
  labelEn: string;
  timeLimitMinutes: number | null;
  autoBypass: boolean;
}

const describe = (steps: RouteStep[]) =>
  steps
    .map(
      (s) =>
        `${s.stepOrder}. ${s.labelEn}` +
        (s.timeLimitMinutes
          ? ` (${s.timeLimitMinutes} min${s.autoBypass ? ", auto bypass" : ""})`
          : ""),
    )
    .join(", ");

// PUT /api/hosting-requests/:id/route — who still has to sign this request.
// Only this request changes, never the hotel's policy, and never a step that
// is already behind it.
router.put(
  "/hosting-requests/:id/route",
  requirePermission("hosting_requests", "change_route"),
  validate({ params: RequestRefParams, body: SigningRouteBody }),
  async (req, res): Promise<void> => {
    const user = su(req);
    const body = req.body as z.infer<typeof SigningRouteBody>;
    const stop = (status: number, code: string, message: string) => {
      res.status(status).json({ success: false, code, message });
    };
    const client = await pool.connect();
    let released = false;
    const release = () => {
      if (!released) client.release();
      released = true;
    };
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT id, status, current_step_order, request_number, property_id,
                rejected_at_step
           FROM public.hosting_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      const request = found.rows[0];
      if (
        !request ||
        !canAccessProperty(
          request.property_id,
          user.propertyIds,
          user.isSystemAdmin,
        )
      ) {
        await client.query("ROLLBACK");
        return stop(404, "NOT_FOUND", "الطلب غير موجود / Request not found");
      }
      if (request.status !== "in_signing") {
        await client.query("ROLLBACK");
        return stop(
          409,
          "NOT_IN_SIGNING",
          "مسار التوقيع بيتغير والطلب قيد التوقيع بس / The route can only change while the request is being signed",
        );
      }
      const current = Number(request.current_step_order);
      if (current !== body.currentStepOrder) {
        await client.query("ROLLBACK");
        return stop(
          409,
          "REQUEST_MOVED",
          "الطلب اتحرك لخطوة تانية وانت بتعدّل، حدّث الصفحة وجرب تاني / The request moved to another step meanwhile; reload the page and try again",
        );
      }

      const old = await client.query(
        `SELECT step_order, role_required, label_ar, label_en,
                time_limit_minutes, auto_bypass, waiting_since
           FROM public.hosting_request_approval_steps
          WHERE request_id = $1 AND step_order >= $2 ORDER BY step_order`,
        [request.id, current],
      );
      const before: RouteStep[] = old.rows.map((s: any) => ({
        stepOrder: Number(s.step_order),
        roleRequired: s.role_required,
        labelAr: s.label_ar || s.role_required,
        labelEn: s.label_en || s.role_required,
        timeLimitMinutes: s.time_limit_minutes,
        autoBypass: s.auto_bypass,
      }));
      const after: RouteStep[] = body.steps.map((s, i) => {
        const roleRequired = approvalRoleKey(s.roleRequired);
        return {
          stepOrder: current + i,
          roleRequired,
          labelAr: s.labelAr || s.labelEn || roleRequired,
          labelEn: s.labelEn || s.labelAr || roleRequired,
          ...stepTiming(s),
        };
      });

      const unchanged = JSON.stringify(before) === JSON.stringify(after);
      const [first] = after;
      const newSigner = before[0]?.roleRequired !== first.roleRequired;
      if (!unchanged) {
        // The step that is waiting keeps its start time only if nothing about
        // it changed: a new limit counts from now, so it cannot already be over.
        const keepsClock =
          !newSigner &&
          before[0]?.timeLimitMinutes === first.timeLimitMinutes &&
          before[0]?.autoBypass === first.autoBypass;
        await client.query(
          `DELETE FROM public.hosting_request_approval_steps
            WHERE request_id = $1 AND step_order >= $2`,
          [request.id, current],
        );
        for (const s of after) {
          await client.query(
            `INSERT INTO public.hosting_request_approval_steps
               (request_id, step_order, role_required, label_ar, label_en,
                status, time_limit_minutes, auto_bypass, waiting_since)
             VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7,
                     CASE WHEN $8 THEN COALESCE($9::timestamptz, NOW()) END)`,
            [
              request.id,
              s.stepOrder,
              s.roleRequired,
              s.labelAr,
              s.labelEn,
              s.timeLimitMinutes,
              s.autoBypass,
              s === first,
              keepsClock ? old.rows[0].waiting_since : null,
            ],
          );
        }
        // A request returned one step back names the step that returned it:
        // follow that post to its new place, or drop the note with it.
        const returnedBy = before.find(
          (s) => s.stepOrder === Number(request.rejected_at_step),
        )?.roleRequired;
        const returnedAt = returnedBy
          ? (after.find(
              (s) => s.stepOrder > current && s.roleRequired === returnedBy,
            )?.stepOrder ?? null)
          : request.rejected_at_step;
        await client.query(
          `UPDATE public.hosting_requests
              SET rejected_at_step = $2,
                  rejection_reason = CASE WHEN $2::int IS NULL THEN NULL
                                          ELSE rejection_reason END,
                  route_changes = route_changes || $3::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            request.id,
            returnedAt,
            JSON.stringify([
              {
                at: new Date().toISOString(),
                by: user.username,
                byUserId: user.userId,
                reason: body.reason || null,
                before,
                after,
              },
            ]),
          ],
        );
      }
      await client.query("COMMIT");
      release();

      let waitingWithNoSigner = null;
      if (!unchanged) {
        await logActivity({
          req,
          propertyId: request.property_id,
          username: user.username,
          userId: user.userId,
          userRole: user.userRole,
          action: "HOSTING_REQUEST_ROUTE_CHANGED",
          actionType: "UPDATE",
          module: "hosting-requests",
          entityType: "hosting_request",
          entityId: request.id,
          severity: "warning",
          details:
            `Signing route of ${request.request_number} changed from [${describe(before)}] to [${describe(after)}]` +
            (body.reason ? `: ${body.reason}` : ""),
        });
        const step = newSigner ? await pendingStep(request.id) : null;
        if (step)
          waitingWithNoSigner = tellSigners(step, {
            requestId: request.id,
            requestNumber: request.request_number,
            propertyId: request.property_id,
            titleEn: "Hosting request sent to you to sign",
            titleAr: "طلب استضافة اتحوّل لتوقيعك",
          });
        refreshRequests(request.property_id);
      }
      res.json({
        success: true,
        data: await getRequestWithSteps(
          request.id,
          user.propertyIds,
          user.isSystemAdmin,
        ),
        waitingWithNoSigner,
      });
    } catch (err: unknown) {
      if (!released) await client.query("ROLLBACK").catch(() => {});
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    } finally {
      release();
    }
  },
);

export default router;
