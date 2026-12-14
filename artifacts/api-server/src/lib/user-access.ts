// Which users an actor may view or change. System admins (super_admin /
// system_admin / isSystemAdmin) may act on anyone. Everyone else only on
// users that share one of their properties and are not admins themselves
// (admin, super_admin, system_admin), plus themselves.

const ROOT_ROLES = ["super_admin", "system_admin"];
const ADMIN_ROLES = [...ROOT_ROLES, "admin"];

type UserLike = {
  id?: number | null;
  roles?: string[] | null;
  isSystemAdmin?: boolean | null;
  propertyId?: number | null;
  propertyIds?: number[] | null;
};

const lowerRoles = (u: UserLike) =>
  (u.roles ?? []).map((r) => String(r).trim().toLowerCase());

export const isRootUser = (u: UserLike | null | undefined): boolean =>
  !!u &&
  (!!u.isSystemAdmin || lowerRoles(u).some((r) => ROOT_ROLES.includes(r)));

const propertiesOf = (u: UserLike): number[] =>
  [...(u.propertyIds ?? []), u.propertyId]
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);

/**
 * @param mode "view" ignores the target's role (a manager may see an admin of
 *             their hotel); "manage" also refuses admin targets.
 */
export function canActOnUser(
  actor: UserLike | null | undefined,
  target: UserLike,
  mode: "view" | "manage",
): boolean {
  if (!actor) return false;
  if (isRootUser(actor)) return true;
  if (actor.id != null && target.id != null && actor.id === target.id) {
    return true;
  }
  if (isRootUser(target)) return false;
  if (
    mode === "manage" &&
    lowerRoles(target).some((r) => ADMIN_ROLES.includes(r))
  ) {
    return false;
  }
  const mine = new Set(propertiesOf(actor));
  return propertiesOf(target).some((p) => mine.has(p));
}

// ─── Access-field changes ─────────────────────────────────────────────────
// The fields that decide what an account may do. A non-root user may never
// change their own (canActOnUser lets everyone act on themselves for profile
// edits such as name or email), and loosening them for someone else counts as
// granting and goes through the escalation check.

export const ACCESS_FIELDS = [
  "roles",
  "permissions",
  "deniedPermissions",
  "permissionScopes",
  "propertyIds",
  "propertyId",
  "status",
] as const;
export type AccessField = (typeof ACCESS_FIELDS)[number];

type AccessRecord = {
  roles?: unknown;
  permissions?: unknown;
  deniedPermissions?: unknown;
  permissionScopes?: unknown;
  propertyIds?: unknown;
  propertyId?: unknown;
  status?: unknown;
};

const normStr = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase();

const strSet = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map(normStr).filter(Boolean))].sort() : [];

const idList = (v: unknown): number[] =>
  Array.isArray(v)
    ? [
        ...new Set(v.map(Number).filter((n) => Number.isFinite(n) && n > 0)),
      ].sort((a, b) => a - b)
    : [];

/** Scope map with normalised keys and sorted ids; empty lists dropped. */
export function normalizeScopeMap(v: unknown): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, ids] of Object.entries(v as Record<string, unknown>)) {
    const key = normStr(k);
    const list = idList(ids);
    if (key && list.length > 0) out[key] = list;
  }
  return out;
}

const sameList = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const storedProperties = (u: AccessRecord): number[] => {
  const list = idList(u.propertyIds);
  if (list.length > 0) return list;
  return idList([u.propertyId]);
};

const statusOf = (v: unknown) =>
  String(v ?? "ACTIVE")
    .trim()
    .toUpperCase() || "ACTIVE";

/**
 * The access fields `update` would actually change on `current`. Fields that
 * are absent from the update, or sent with the value already stored, are not
 * reported (the admin UI resends the whole record on every save).
 */
export function changedAccessFields(
  current: AccessRecord,
  update: AccessRecord,
): AccessField[] {
  const changed: AccessField[] = [];
  const has = (k: AccessField) => update[k] !== undefined;
  for (const k of ["roles", "permissions", "deniedPermissions"] as const) {
    if (has(k) && !sameList(strSet(update[k]), strSet(current[k]))) {
      changed.push(k);
    }
  }
  if (
    has("permissionScopes") &&
    JSON.stringify(normalizeScopeMap(update.permissionScopes)) !==
      JSON.stringify(normalizeScopeMap(current.permissionScopes))
  ) {
    changed.push("permissionScopes");
  }
  if (
    has("propertyIds") &&
    !sameList(idList(update.propertyIds), storedProperties(current))
  ) {
    changed.push("propertyIds");
  }
  if (
    has("propertyId") &&
    update.propertyId !== null &&
    Number(update.propertyId) !== Number(current.propertyId)
  ) {
    changed.push("propertyId");
  }
  if (has("status") && statusOf(update.status) !== statusOf(current.status)) {
    changed.push("status");
  }
  return changed;
}

const spellings = (p: string) => [p, p.replace(":", "."), p.replace(".", ":")];

export interface RelaxedAccess {
  /** Permissions the update effectively grants by un-denying or un-scoping. */
  permissions: string[];
  /** Property ids newly added to a permission scope. */
  properties: number[];
  /** Scope keys that became wider, with the new scope (null = unrestricted). */
  scopes: { key: string; ids: number[] | null }[];
}

/**
 * What an update loosens without listing it under `permissions`: denied
 * permissions it removes, and permission scopes it widens (more properties,
 * or the scope dropped so the permission applies everywhere).
 */
export function relaxedAccess(
  current: AccessRecord,
  update: AccessRecord,
): RelaxedAccess {
  const permissions = new Set<string>();
  const properties = new Set<number>();
  const scopes: RelaxedAccess["scopes"] = [];

  if (update.deniedPermissions !== undefined) {
    const next = new Set(strSet(update.deniedPermissions).flatMap(spellings));
    for (const p of strSet(current.deniedPermissions)) {
      if (p === "none") continue;
      if (!spellings(p).some((s) => next.has(s))) permissions.add(p);
    }
  }

  if (update.permissionScopes !== undefined) {
    const before = normalizeScopeMap(current.permissionScopes);
    const after = normalizeScopeMap(update.permissionScopes);
    const afterFor = (key: string) =>
      spellings(key)
        .map((s) => after[s])
        .find(Boolean);
    for (const [key, oldIds] of Object.entries(before)) {
      const newIds = afterFor(key);
      if (!newIds) {
        permissions.add(key);
        scopes.push({ key, ids: null });
        continue;
      }
      const added = newIds.filter((id) => !oldIds.includes(id));
      if (added.length > 0) {
        permissions.add(key);
        added.forEach((id) => properties.add(id));
        scopes.push({ key, ids: newIds });
      }
    }
  }

  return {
    permissions: [...permissions],
    properties: [...properties],
    scopes,
  };
}

/**
 * True when every widened scope stays inside the actor's own scope for that
 * permission (an actor limited to some properties for a permission cannot
 * hand it out for other properties, or unrestricted).
 */
export function scopesWithinActor(
  actorScopes: unknown,
  widened: RelaxedAccess["scopes"],
): boolean {
  const mine = normalizeScopeMap(actorScopes);
  for (const { key, ids } of widened) {
    const own = spellings(key)
      .map((s) => mine[s])
      .find(Boolean);
    if (!own) continue; // actor is unrestricted for this permission
    if (!ids || ids.some((id) => !own.includes(id))) return false;
  }
  return true;
}
