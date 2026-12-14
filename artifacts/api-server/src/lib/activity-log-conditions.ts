import { or, sql, type AnyColumn, type SQL } from "drizzle-orm";

/** The activity_logs columns the list/stats filters read. */
export interface ActivityLogFilterColumns {
  username: AnyColumn;
  action: AnyColumn;
  actionType: AnyColumn;
  details: AnyColumn;
  ipAddress: AnyColumn;
  entityType: AnyColumn;
  userRole: AnyColumn;
}

/**
 * Free-text search over an activity log row. Built with `or(...)` so the
 * whole alternation is parenthesised: a bare `a ILIKE p OR b ILIKE p` joined
 * with `and(...)` would bind as `(scope AND a ILIKE p) OR b ILIKE p` and leak
 * other properties' rows past the tenant filter.
 */
export function activityLogSearchCondition(
  t: ActivityLogFilterColumns,
  search: string,
): SQL {
  const p = `%${search}%`;
  return or(
    sql`${t.username} ILIKE ${p}`,
    sql`${t.action} ILIKE ${p}`,
    sql`${t.details}::text ILIKE ${p}`,
    sql`${t.ipAddress} ILIKE ${p}`,
    sql`${t.entityType} ILIKE ${p}`,
    sql`${t.userRole} ILIKE ${p}`,
  ) as SQL;
}

/** Login events (parenthesised so it composes with ANDed filters). */
export function activityLogLoginPredicate(t: ActivityLogFilterColumns): SQL {
  return sql`(UPPER(${t.actionType}) = 'LOGIN' OR UPPER(${t.action}) = 'LOGIN')`;
}

/** Delete events (parenthesised so it composes with ANDed filters). */
export function activityLogDeletePredicate(t: ActivityLogFilterColumns): SQL {
  return sql`(UPPER(${t.actionType}) = 'DELETE' OR UPPER(${t.action}) LIKE '%DELETE%')`;
}
