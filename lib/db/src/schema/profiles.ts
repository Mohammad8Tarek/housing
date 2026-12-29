import {
  pgTable,
  text,
  serial,
  integer,
  timestamp,
  boolean,
  index,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const profilesTable = pgTable(
  "profiles",
  {
    id: serial("id").primaryKey(),
    profileId: text("profile_id").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    thirdName: text("third_name").notNull().default(""),
    fourthName: text("fourth_name").notNull().default(""),
    firstNameAr: text("first_name_ar").default(""),
    lastNameAr: text("last_name_ar").default(""),
    thirdNameAr: text("third_name_ar").default(""),
    fourthNameAr: text("fourth_name_ar").default(""),
    nationalId: text("national_id").notNull(),
    nationality: text("nationality").notNull().default(""),
    address: text("address").notNull().default(""),
    jobTitle: text("job_title").notNull().default(""),
    jobTitleAr: text("job_title_ar").default(""),
    level: text("level").notNull().default(""),
    phone: text("phone").notNull().default(""),
    department: text("department").notNull().default(""),
    departmentAr: text("department_ar").default(""),
    status: text("status").notNull().default("UNASSIGNED"),
    hireDate: text("hire_date").notNull(),
    gender: text("gender").notNull().default("M"),
    employmentType: text("employment_type").notNull().default("INTERNAL"),
    companyName: text("company_name").default(""),
    idImage: text("id_image"),
    photoUrl: text("photo_url"),
    email: text("email").notNull().default(""),
    emergencyContact: text("emergency_contact").notNull().default(""),
    dateOfBirth: text("date_of_birth").notNull().default(""),
    vacationStartDate: text("vacation_start_date"),
    vacationEndDate: text("vacation_end_date"),
    vacationNotes: text("vacation_notes").default(""),
    contractEndDate: text("contract_end_date"),
    // Open-ended contract (عقد مفتوح): no fixed end date by design. When true,
    // contractEndDate is expected to be null and expiry alerts skip this profile.
    openContract: boolean("open_contract").notNull().default(false),
    // Expiry of the ID card (or of the document whose number is in
    // nationalId) and of the passport, YYYY-MM-DD. Empty/null when unknown.
    // Housing staff are alerted before they run out (lib/document-expiry.ts).
    idExpiryDate: text("id_expiry_date"),
    passportExpiryDate: text("passport_expiry_date"),
    // Part of the department (القسم الفرعي), in HR's words.
    section: text("section").notNull().default(""),
    // Current contract: its type in HR's words and its start, YYYY-MM-DD.
    contractType: text("contract_type").notNull().default(""),
    contractStartDate: text("contract_start_date"),
    // SINGLE, MARRIED, DIVORCED, WIDOWED, or "" when unknown.
    maritalStatus: text("marital_status").notNull().default(""),
    previousProfileId: text("previous_profile_id").default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_profiles_profile_id").on(table.profileId),
    index("idx_profiles_national_id").on(table.nationalId),
    index("idx_profiles_department").on(table.department),
    index("idx_profiles_status").on(table.status),
    index("idx_profiles_phone").on(table.phone),
  ],
);

export const insertProfileSchema = createInsertSchema(profilesTable).omit({
  id: true,
  createdAt: true,
});
export type InsertProfile = z.infer<typeof insertProfileSchema>;
export type Profile = typeof profilesTable.$inferSelect;

export const profileDocumentsTable = pgTable(
  "profile_documents",
  {
    id: serial("id").primaryKey(),
    profileId: integer("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    fileType: text("file_type").notNull(),
    fileData: text("file_data").notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_profile_documents_profile_id").on(table.profileId)],
);

export const profileVacationsTable = pgTable(
  "profile_vacations",
  {
    id: serial("id").primaryKey(),
    profileId: integer("profile_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    actualReturnDate: text("actual_return_date"),
    notes: text("notes").default(""),
    status: text("status").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("idx_profile_vacations_profile_id").on(table.profileId)],
);
