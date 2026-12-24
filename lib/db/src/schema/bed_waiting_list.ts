import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  serial,
  integer,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Employees without a bed who wait for one (per property). An entry is
 * WAITING until the person is housed (HOUSED, set by the server) or someone
 * takes them off the list (CANCELLED).
 */
export const bedWaitingListTable = pgTable(
  "bed_waiting_list",
  {
    id: serial("id").primaryKey(),
    profileId: integer("profile_id").notNull(),
    status: text("status").notNull().default("WAITING"),
    notes: text("notes").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: text("closed_by"),
    // The stay that ended the wait.
    assignmentId: integer("assignment_id"),
  },
  (table) => [
    index("idx_bed_waiting_list_status").on(table.status, table.createdAt),
    uniqueIndex("uq_bed_waiting_list_one_waiting")
      .on(table.profileId)
      .where(sql`status = 'WAITING'`),
  ],
);

export type BedWaitingEntry = typeof bedWaitingListTable.$inferSelect;
