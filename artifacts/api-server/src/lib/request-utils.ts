export function getTenantId(req: any): number {
  return (
    Number(req.query?.propertyId) ||
    Number(req.body?.propertyId) ||
    Number(req.session?.propertyId) ||
    Number(req.session?.portal?.propertyId) ||
    0
  );
}

function positiveId(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * The property a write acts on, for handlers whose permission was checked by
 * requirePermission (which scopes on getTenantId: query first, then body).
 * A request naming one property in the query and another in the body would
 * be checked against the first and act on the second, so that is refused:
 * returns null on a mismatch (answer 400), otherwise the same property the
 * permission check used (0 when the request names none).
 */
export function getCheckedPropertyId(req: any): number | null {
  const fromQuery = positiveId(req.query?.propertyId);
  const fromBody = positiveId(req.body?.propertyId);
  if (fromQuery && fromBody && fromQuery !== fromBody) return null;
  return fromQuery || fromBody;
}

/**
 * Tenant scope check for cross-property record resolution.
 *
 * `allowedPropertyIds === null` means "unrestricted" — a system admin, or a
 * path that enforces ownership some other way. Otherwise the property must be a
 * positive id present in the caller's allowed list. Used to confine
 * find-across-all-properties loops (e.g. the gate handlers) so a foreign hotel
 * is never searched or resolved.
 */
export function isPropertyInScope(
  allowedPropertyIds: number[] | null,
  propertyId: number,
): boolean {
  if (allowedPropertyIds === null) return true;
  return (
    Number.isFinite(propertyId) &&
    propertyId > 0 &&
    allowedPropertyIds.includes(propertyId)
  );
}

export function su(req: any) {
  return {
    username: req?.session?.username ?? "system",
    userId: req?.session?.userId,
    userRole: req?.session?.userRole,
  };
}

/** Whether the caller may act on this hotel's records (no response sent). */
export function hasPropertyAccess(req: any, propertyId: number): boolean {
  const authUser = req?.authUser;
  return !(
    authUser &&
    !authUser.isSystemAdmin &&
    Array.isArray(authUser.propertyIds) &&
    authUser.propertyIds.length > 0 &&
    !authUser.propertyIds.includes(Number(propertyId))
  );
}

/**
 * Block a non-system-admin from acting on a record that lives in a hotel they
 * are not a member of. Handlers that resolve the owning property from a record
 * id (find*AcrossAllProperties) MUST call this with the resolved propertyId
 * before reading or writing it — otherwise `requirePermission` only checks the
 * caller's OWN property and cross-tenant access slips through.
 *
 * Returns false (and sends HTTP 403) when access is denied; true otherwise.
 * System admins and sessions with no explicit propertyIds are allowed through,
 * matching the existing reservations/assignments guards.
 */
export function assertPropertyAccess(
  req: any,
  res: any,
  propertyId: number,
): boolean {
  if (!hasPropertyAccess(req, propertyId)) {
    res.status(403).json({ error: "Access denied to this hotel's data" });
    return false;
  }
  return true;
}
