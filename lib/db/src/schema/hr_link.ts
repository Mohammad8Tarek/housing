import {
  boolean,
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

// An HR account to read employees with: address, branch, user and password. The
// password is encrypted (lib/mfa.ts encryptSecret) and never sent to a browser.
export const hrLinkSourcesTable = pgTable(
  "hr_link_sources",
  {
    id: serial("id").primaryKey(),
    propertyId: integer("property_id").notNull(),
    label: text("label").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    url: text("url").notNull(),
    username: text("username").notNull().default(""),
    passwordEnc: text("password_enc"),
    branch: text("branch").notNull().default(""),
    // Read by the server itself, without the program in the hotel
    direct: boolean("direct").notNull().default(false),
    updatedBy: text("updated_by").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_hr_link_sources_property").on(table.propertyId)],
);

/** The account of one request, password still encrypted. */
export interface HrLinkAccount {
  url: string;
  username: string;
  passwordEnc: string;
  branch: string;
}
/** What came back besides employees. */
export interface HrLinkInfo {
  /** A test: how many employees the account sees, and in which hotels */
  test?: { total: number; locations: string[] };
  /** The branches HR offers, when the one given is missing or wrong */
  branches?: { name: string; number: string }[];
  /** The names of fields Housing did not accept, never what was in them */
  refused?: string[];
}

// Something the bridge is asked to read. `employees` is what it answered, kept
// for one day at most (routes/hr-link-bridge.ts) and never part of a backup.
export const hrLinkRequestsTable = pgTable(
  "hr_link_requests",
  {
    id: serial("id").primaryKey(),
    propertyId: integer("property_id").notNull(),
    // ONE employee by number, ALL employees the HR account can see, or a TEST
    // of the account
    kind: text("kind").notNull(),
    employeeCode: text("employee_code"),
    // PENDING -> RUNNING -> DONE | FAILED
    status: text("status").notNull().default("PENDING"),
    errorCode: text("error_code"),
    // Emptied when the bridge picks the request up
    account: jsonb("account").$type<HrLinkAccount>(),
    employees: jsonb("employees"),
    info: jsonb("info").$type<HrLinkInfo>(),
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
