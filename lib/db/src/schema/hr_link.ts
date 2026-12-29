import {
  pgTable,
  index,
  integer,
  jsonb,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// HR Link: employees read from the company HR web system by a small program
// inside the hotel network (interfaces/hr-link-bridge). Separate from HR Sync
// (hr_sync_config), which it neither reads nor changes.

// One row per property that has a bridge. Only the hash of its key is kept.
export const hrLinkTable = pgTable("hr_link", {
  propertyId: integer("property_id").primaryKey(),
  keyHash: text("key_hash").notNull().unique(),
  keyHint: text("key_hint").notNull().default(""),
  createdBy: text("created_by").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  bridgeVersion: text("bridge_version"),
});

// Something the bridge is asked to read. `employees` is what it answered, kept
// for one day at most (routes/hr-link-bridge.ts) and never part of a backup.
export const hrLinkRequestsTable = pgTable(
  "hr_link_requests",
  {
    id: serial("id").primaryKey(),
    propertyId: integer("property_id").notNull(),
    // ONE employee by number, or ALL employees the HR account can see
    kind: text("kind").notNull(),
    employeeCode: text("employee_code"),
    // PENDING -> RUNNING -> DONE | FAILED
    status: text("status").notNull().default("PENDING"),
    errorCode: text("error_code"),
    employees: jsonb("employees"),
    requestedBy: text("requested_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_hr_link_requests_property").on(table.propertyId, table.status),
  ],
);

export type HrLinkRequest = typeof hrLinkRequestsTable.$inferSelect;
