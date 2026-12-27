import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  serial,
  integer,
  date,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * The daily cleaning plan (per property): which housekeeping worker cleans
 * which room on which day. A task is PENDING until the room is clean (DONE).
 * A room has one open task a day; it can be done and assigned again.
 */
export const cleaningTasksTable = pgTable(
  "cleaning_tasks",
  {
    id: serial("id").primaryKey(),
    planDate: date("plan_date").notNull(),
    roomId: integer("room_id").notNull(),
    workerId: integer("worker_id").notNull(),
    // Kept on the row: the worker may be deleted later.
    workerName: text("worker_name").notNull().default(""),
    status: text("status").notNull().default("PENDING"),
    // Why the supervisor sent it back, shown to the worker.
    notes: text("notes").notNull().default(""),
    createdBy: text("created_by").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneBy: text("done_by"),
  },
  (table) => [
    index("idx_cleaning_tasks_date_worker").on(table.planDate, table.workerId),
    uniqueIndex("uq_cleaning_tasks_one_open")
      .on(table.planDate, table.roomId)
      .where(sql`status = 'PENDING'`),
  ],
);

export type CleaningTask = typeof cleaningTasksTable.$inferSelect;
