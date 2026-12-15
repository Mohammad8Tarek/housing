// The hotels a report for "all" covers (All Properties mode). Kept apart
// from report-property-scope.ts, which stays free of the database.
import type { Request } from "express";
import { db, propertiesTable } from "@workspace/db";
import {
  scopeAllowsProperty,
  type PermissionAction,
  type PermissionModule,
} from "../middlewares/permissions.js";

/**
 * The hotels a request for "all" covers: every active hotel for a system
 * admin, otherwise the user's own hotels, minus any the user's scoped
 * permission for `module.action` leaves out.
 */
export async function reportPropertyList(
  req: Request,
  module: PermissionModule = "reports",
  action: PermissionAction = "view",
): Promise<{ id: number; name: string }[]> {
  const user = (req as any).authUser;
  const isSysAdmin =
    user?.isSystemAdmin ||
    user?.roles?.includes("super_admin") ||
    user?.roles?.includes("system_admin");
  const mine = new Set<number>(
    (user?.propertyIds?.length
      ? user.propertyIds
      : user?.propertyId
        ? [user.propertyId]
        : []
    ).map(Number),
  );
  const rows = await db
    .select({
      id: propertiesTable.id,
      name: propertiesTable.name,
      displayName: propertiesTable.displayName,
      status: propertiesTable.status,
    })
    .from(propertiesTable);
  return rows
    .filter(
      (p) =>
        String(p.status ?? "active").toLowerCase() === "active" &&
        (isSysAdmin || mine.has(p.id)) &&
        (!user || scopeAllowsProperty(user, module, action, p.id)),
    )
    .sort((a, b) => a.id - b.id)
    .map((p) => ({ id: p.id, name: p.displayName || p.name }));
}

/** True when the request asks for every hotel (?propertyId=all|0|-1). */
export function isAllPropertiesRequest(req: Request): boolean {
  const raw = String(req.query.propertyId ?? "")
    .trim()
    .toLowerCase();
  return raw === "all" || raw === "0" || raw === "-1";
}
