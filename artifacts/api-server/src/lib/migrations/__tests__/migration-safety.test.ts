import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../public-migrations";
import { TENANT_MIGRATIONS } from "../tenant-migrations";

// These guard the production deploy path: the app runs MIGRATIONS on every
// boot, so a column that leaves this list silently stops being created on
// live databases. They also assert the whole set stays idempotent and
// non-destructive, which is what makes an unattended deploy safe on real data.

const q = (m: { q?: string; query?: string }) => m.q ?? (m as any).query ?? "";

describe("public MIGRATIONS — deploy safety", () => {
  it("registers the users.denied_permissions column, idempotently", () => {
    const m = MIGRATIONS.find((x) => x.name === "users.denied_permissions");
    expect(m, "denied_permissions migration must exist").toBeTruthy();
    expect(m!.q).toMatch(/ADD COLUMN IF NOT EXISTS\s+denied_permissions/i);
    expect(m!.q).toMatch(/DEFAULT/i);
  });

  it("registers the global app_config table, idempotently", () => {
    const m = MIGRATIONS.find((x) => x.name === "public.app_config_table");
    expect(m, "app_config table migration must exist").toBeTruthy();
    expect(m!.q).toMatch(/CREATE TABLE IF NOT EXISTS public\.app_config/i);
  });

  it("registers the users.permission_scopes column, idempotently", () => {
    const m = MIGRATIONS.find((x) => x.name === "users.permission_scopes");
    expect(m, "permission_scopes migration must exist").toBeTruthy();
    expect(m!.q).toMatch(/ADD COLUMN IF NOT EXISTS\s+permission_scopes/i);
    expect(m!.q).toMatch(/jsonb/i);
    expect(m!.q).toMatch(/DEFAULT/i);
  });

  it("every ADD COLUMN in the set uses IF NOT EXISTS (idempotent)", () => {
    for (const m of MIGRATIONS) {
      const sql = q(m);
      if (/\bADD COLUMN\b/i.test(sql)) {
        expect(
          /ADD COLUMN IF NOT EXISTS/i.test(sql),
          `migration "${m.name}" adds a column without IF NOT EXISTS`,
        ).toBe(true);
      }
    }
  });

  it("every CREATE TABLE in the set uses IF NOT EXISTS (idempotent)", () => {
    for (const m of [...MIGRATIONS, ...TENANT_MIGRATIONS]) {
      const sql = q(m);
      if (/\bCREATE TABLE\b/i.test(sql)) {
        expect(
          /CREATE TABLE IF NOT EXISTS/i.test(sql),
          `migration "${m.name}" creates a table without IF NOT EXISTS`,
        ).toBe(true);
      }
    }
  });

  it("contains no unguarded destructive statements (no DROP TABLE/TRUNCATE)", () => {
    for (const m of [...MIGRATIONS, ...TENANT_MIGRATIONS]) {
      const sql = q(m);
      expect(/\bDROP TABLE\b/i.test(sql), `"${m.name}" drops a table`).toBe(
        false,
      );
      expect(/\bTRUNCATE\b/i.test(sql), `"${m.name}" truncates a table`).toBe(
        false,
      );
      // A bare DROP COLUMN (without IF EXISTS) would be both destructive and
      // non-idempotent; guarded DROP COLUMN IF EXISTS on provisioning is fine.
      if (/\bDROP COLUMN\b/i.test(sql)) {
        expect(
          /DROP COLUMN IF EXISTS/i.test(sql),
          `"${m.name}" drops a column without IF EXISTS`,
        ).toBe(true);
      }
    }
  });
});

// The startup migrations also run on other installations with their own
// data, so a migration that changes rows must be guarded and recoverable.
describe("data-changing startup migrations — safe on any installation", () => {
  const all = [...MIGRATIONS, ...TENANT_MIGRATIONS];
  const byName = (name: string) => all.find((m) => m.name === name);

  it("no migration targets one installation's records by a hard-coded id", () => {
    for (const m of all) {
      expect(
        /profile_id\s*=\s*'\d+'/i.test(q(m)),
        `"${m.name}" changes a specific employee's rows`,
      ).toBe(false);
    }
  });

  it("every DELETE keeps a copy of the rows it removes", () => {
    for (const m of all) {
      const sql = q(m);
      if (/\bDELETE FROM\b/i.test(sql)) {
        expect(
          /INSERT INTO\s+\S*_backup\b/i.test(sql),
          `"${m.name}" deletes rows without backing them up`,
        ).toBe(true);
        expect(
          sql.search(/INSERT INTO\s+\S*_backup\b/i) <
            sql.search(/\bDELETE FROM\b/i),
          `"${m.name}" must back up before it deletes`,
        ).toBe(true);
      }
    }
  });

  it("portal-account dedup only acts when duplicates exist and keeps the used account", () => {
    const sql = q(byName("profile_portal_accounts.dedup_keep_latest")!);
    expect(sql).toMatch(
      /IF EXISTS \(\s*SELECT 1 FROM profile_portal_accounts\s+GROUP BY profile_id HAVING count\(\*\) > 1/i,
    );
    expect(sql).toMatch(/last_login_at/);
    expect(sql).toMatch(/profile_portal_accounts_dedup_backup/);
  });

  it("the duplicate-stay hotfix for one employee no longer changes data", () => {
    expect(q(byName("fix.duplicate_assignment_10575")!).trim()).toBe(
      "SELECT 1",
    );
  });

  it("the WhatsApp welcome-message rewrite runs once and backs up what it replaces", () => {
    const sql = q(
      byName("property_whatsapp_configs.portal_login_instructions")!,
    );
    expect(sql).toMatch(/FROM public\.data_migrations_applied/);
    expect(sql).toMatch(/INSERT INTO public\.data_migrations_applied/);
    expect(sql).toMatch(/whatsapp_welcome_template_backup/);
    expect(sql.indexOf("whatsapp_welcome_template_backup")).toBeLessThan(
      sql.indexOf("UPDATE public.property_whatsapp_configs"),
    );
  });

  it("every UPDATE runs once per database, so an admin's later edit stays", () => {
    for (const m of all) {
      const sql = q(m);
      if (/\bUPDATE\s+\S+\s+SET\b/i.test(sql) || /\bUPDATE %I\./i.test(sql)) {
        expect(
          /FROM public\.data_migrations_applied/.test(sql) &&
            /INSERT INTO public\.data_migrations_applied/.test(sql),
          `"${m.name}" changes rows on every boot`,
        ).toBe(true);
      }
    }
  });

  it("the policy-exception permission grant runs once", () => {
    const sql = q(byName("users.grant_policy_exception_permissions")!);
    expect(sql).toMatch(/'users\.grant_policy_exception_permissions'/);
    expect(sql.indexOf("FROM public.data_migrations_applied")).toBeLessThan(
      sql.indexOf("UPDATE public.users"),
    );
  });
});
