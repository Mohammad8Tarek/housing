import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { PgDialect, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import {
  activityLogDeletePredicate,
  activityLogLoginPredicate,
  activityLogSearchCondition,
} from "../activity-log-conditions";

const t = pgTable("activity_logs", {
  propertyId: integer("property_id"),
  username: text("username"),
  action: text("action"),
  actionType: text("action_type"),
  details: jsonb("details"),
  ipAddress: text("ip_address"),
  entityType: text("entity_type"),
  userRole: text("user_role"),
});
const dialect = new PgDialect();
const render = (c: any) => dialect.sqlToQuery(c).sql;

describe("activity log filter conditions", () => {
  it("keeps the search alternation inside the property scope", () => {
    const where = render(
      and(eq(t.propertyId, 1), activityLogSearchCondition(t, "x")),
    );
    // The whole OR group must be parenthesised after the AND.
    expect(where).toMatch(/^\("activity_logs"\."property_id" = \$1 and \(/);
    expect(where.endsWith("))")).toBe(true);
    const orGroup = where.slice(where.indexOf(" and (") + 5, -1);
    expect(orGroup.startsWith("(")).toBe(true);
    expect(orGroup.endsWith(")")).toBe(true);
    expect(orGroup.match(/ or /g)).toHaveLength(5);
  });

  it("parenthesises the login and delete predicates", () => {
    for (const p of [
      activityLogLoginPredicate(t),
      activityLogDeletePredicate(t),
    ]) {
      const s = render(and(eq(t.propertyId, 1), p));
      expect(s).toMatch(/ and \(UPPER\(.* OR .*\)\)$/);
    }
  });
});
