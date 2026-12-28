const HOSTING_REQUEST_KEYS = [
  "/api/hosting-requests",
  "hosting-requests",
  "hosting-history",
];

/**
 * Which cached queries a live update ("module") makes stale.
 *
 * A query is matched by the first part of its key, so a page only refreshes by
 * itself when its key starts with one of the paths below.
 */
export const MODULE_QUERY_KEYS: Record<string, string[]> = {
  assignments: ["/api/assignments"],
  profiles: ["/api/profiles"],
  rooms: ["/api/rooms", "/api/housekeeping-plan"],
  housekeeping: ["/api/rooms", "/api/maintenance", "/api/housekeeping-plan"],
  maintenance: ["/api/maintenance"],
  workers: ["/api/workers", "/api/housekeeping-plan"],
  reservations: ["/api/reservations"],
  hostings: ["/api/hostings"],
  "hosting-requests": HOSTING_REQUEST_KEYS,
  hosting_requests: HOSTING_REQUEST_KEYS,
  activities: ["/api/activities"],
  evaluations: ["/api/evaluations"],
  reports: ["/api/reports"],
  documents: ["/api/documents"],
  smart_locks: ["/api/encoder", "/api/locks", "/api/keys"],
  portal_content: [
    "/api/portal-categories",
    "/api/portal-schedule",
    "/api/portal-reports",
    "/api/portal-food",
  ],
  portal_categories: ["/api/portal-categories"],
  portal_tags: ["/api/portal-categories"],
  portal_notifications: ["/api/portal-notifications"],
  portal_food_transport: ["/api/portal-food"],
  portal_auth: ["/api/portal-auth"],
  profile_portal: ["/api/portal-data", "/api/portal-auth"],
  accommodation: [
    "/api/assignments",
    "/api/rooms",
    "/api/reservations",
    "/api/hostings",
    "/api/hosting-requests",
    "/api/bed-waiting-list",
  ],
  notifications: ["/api/notifications"],
  dashboard: [
    "/api/dashboard/stats",
    "/api/dashboard/occupancy-by-building",
    "/api/dashboard/departure-alerts",
    "/api/dashboard/arrival-alerts",
    "/api/dashboard/recent-activity",
  ],
  buildings: ["/api/buildings"],
  floors: ["/api/floors"],
  users: ["/api/users"],
  settings: ["/api/settings"],
  properties: ["/api/properties"],
  activity_log: ["/api/activity-logs"],
};

const DASHBOARD_MODULES = new Set([
  "assignments",
  "rooms",
  "profiles",
  "housekeeping",
  "maintenance",
  "reservations",
  "hostings",
]);

export function queryKeysForModule(module: string): string[] {
  const keys = MODULE_QUERY_KEYS[module] ?? [];
  return DASHBOARD_MODULES.has(module)
    ? [...keys, ...MODULE_QUERY_KEYS.dashboard!]
    : keys;
}

/** Does a live update of `module` make the query with this key stale? */
export function isQueryOfModule(
  queryKey: readonly unknown[],
  module: string,
): boolean {
  const first = queryKey[0];
  return (
    typeof first === "string" &&
    queryKeysForModule(module).some(
      (k) => first === k || first.startsWith(`${k}/`),
    )
  );
}

/** Cache key of the Guest Hosting page's list. */
export const guestHostingListKey = (...parts: unknown[]) => [
  "/api/hostings",
  "list",
  ...parts,
];
