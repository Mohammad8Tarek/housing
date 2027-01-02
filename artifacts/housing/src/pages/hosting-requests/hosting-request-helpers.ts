import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isQueryOfModule } from "@/lib/ws-query-keys";
import { WORKFLOW_ROLES } from "@/pages/users/utils";

/** Same rule as the server's approvalRoleKey: "HR Manager" -> "hr_manager". */
export function approvalRoleKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * May this user sign a step of `role`? By approval post only (job title or
 * role), like the server: a super admin without the post is refused there, so
 * showing the button would only end in an error.
 */
export function holdsPost(
  user: { jobTitle?: string | null; roles?: string[] | null } | null,
  role: unknown,
): boolean {
  const required = approvalRoleKey(role);
  return (
    !!required &&
    [user?.jobTitle, ...(user?.roles ?? [])]
      .map(approvalRoleKey)
      .includes(required)
  );
}

/**
 * A signer after the first returned the request one step back: it is still in
 * signing, and waits at the post before the one that returned it until that
 * post signs again. The server keeps the step that returned it and the reason
 * on the request itself. Null when it is not waiting on such a return.
 */
export function returnedOneStepBack(request: {
  status?: string | null;
  currentStepOrder?: number | null;
  rejectedAtStep?: number | null;
  rejectionReason?: string | null;
}): { byStep: number; reason: string | null } | null {
  const byStep = Number(request.rejectedAtStep ?? 0);
  if (
    request.status !== "in_signing" ||
    byStep <= Number(request.currentStepOrder ?? 0)
  )
    return null;
  return { byStep, reason: request.rejectionReason || null };
}

/** Reload every open list a change to a hosting request can show up in. */
export function refreshHostingQueries(queryClient: QueryClient): void {
  queryClient.invalidateQueries({
    predicate: (query) =>
      ["hosting-requests", "accommodation", "notifications"].some((module) =>
        isQueryOfModule(query.queryKey, module),
      ),
  });
}

/** The request waits on a post no active user of the hotel holds. */
export function warnNoSigner(
  step: { labelAr: string; labelEn: string } | null | undefined,
  ar: boolean,
): void {
  if (!step) return;
  toast.warning(
    ar
      ? `الطلب ينتظر توقيع ${step.labelAr}، ولا يوجد مستخدم نشط بهذا المنصب في الفندق ليصله الإشعار. حدّد «منصب الاعتماد» لأحد المستخدمين`
      : `The request waits for ${step.labelEn}, and no active user of this hotel holds that post, so nobody was notified. Set the approval post on a user`,
    { duration: 12_000 },
  );
}

/** A visit must hold at least one night; null while it does. */
export function visitNightsError(nights: number, ar: boolean): string | null {
  if (nights >= 1) return null;
  return ar
    ? "الزيارة لازم تكون ليلة واحدة على الأقل، فتاريخ النهاية لازم يكون بعد تاريخ البداية"
    : "The visit must be at least one night, so the end date must be after the start date";
}

export interface RouteStep {
  roleRequired: string;
  labelAr: string;
  labelEn: string;
  timeLimitMinutes: number | null;
  autoBypass: boolean;
}

/**
 * Who a request's own route can send it to: the posts on it already, with the
 * hotel's names for them, then every approval post a user can be given, and
 * the system admin.
 */
export function routeChoices(
  steps: Array<{
    roleRequired: string;
    labelAr?: string | null;
    labelEn?: string | null;
  }>,
): Array<Pick<RouteStep, "roleRequired" | "labelAr" | "labelEn">> {
  const all = [
    ...steps.map((s) => ({
      roleRequired: s.roleRequired,
      labelAr: s.labelAr || s.roleRequired,
      labelEn: s.labelEn || s.roleRequired,
    })),
    ...WORKFLOW_ROLES.filter((r) => r.value !== "none").map((r) => ({
      roleRequired: r.value,
      labelAr: r.labelAr,
      labelEn: r.label,
    })),
    {
      roleRequired: "super_admin",
      labelAr: "مسؤول النظام",
      labelEn: "System Administrator",
    },
  ];
  return all.filter(
    (c, i) => all.findIndex((o) => o.roleRequired === c.roleRequired) === i,
  );
}
