/**
 * hr-link/apply.ts — saves reviewed HR employees as profiles of one property:
 * adds the new ones and updates the ones already here, matched on the employee
 * number. It never changes a profile's status, stay, room, national ID or
 * gender, and never removes anyone.
 */
import { eq, sql } from "drizzle-orm";
import { profilesTable, withTenant } from "@workspace/db";
import { enrichProfileBilingual } from "../bilingual-translator.js";
import { autoRegisterLookups } from "../hr-sync/lookups.js";
import { logger } from "../logger.js";
import { ensureProfilePortalAccount } from "../portal-accounts.js";
import {
  hrNameColumns,
  profileChanges,
  profileFinder,
  reviewRow,
  type Gender,
  type HrEmployee,
} from "./employees.js";

export interface ApplyChoice {
  /** Only these employee numbers; every employee when left out. */
  codes?: string[];
  addNew: boolean;
  updateExisting: boolean;
  /** Same number, different name: update these anyway. */
  confirmedCodes: string[];
  /** For new employees whose gender HR does not give. */
  genders: Record<string, Gender>;
  defaultGender?: Gender;
}

export interface ApplyResult {
  added: string[];
  updated: string[];
  /** New employees left out because nobody said whether man or woman. */
  needGender: string[];
  /** Same number, different name, not confirmed. */
  needCheck: string[];
  failed: string[];
}

export async function applyHrEmployees(
  propertyId: number,
  employees: HrEmployee[],
  choice: ApplyChoice,
): Promise<ApplyResult> {
  const result: ApplyResult = {
    added: [],
    updated: [],
    needGender: [],
    needCheck: [],
    failed: [],
  };
  const wanted = choice.codes ? new Set(choice.codes) : null;
  const confirmed = new Set(choice.confirmedCodes);

  await withTenant(propertyId, async (tenantDb) => {
    // A second press waits for the first and then finds nothing left to do.
    await tenantDb.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('hr_link'), ${propertyId})`,
    );
    const find = profileFinder(await tenantDb.select().from(profilesTable));
    const saved: HrEmployee[] = [];

    for (const e of employees) {
      if (wanted && !wanted.has(e.code)) continue;
      const profile = find(e.code);
      const { kind } = reviewRow(e, profile);

      let write: ((tx: any) => Promise<unknown>) | null = null;
      if (kind === "new" && choice.addNew) {
        const gender =
          e.gender ?? choice.genders[e.code] ?? choice.defaultGender;
        if (!gender) {
          result.needGender.push(e.code);
          continue;
        }
        const values = enrichProfileBilingual({
          ...hrNameColumns(e),
          profileId: e.code,
          nationalId: "",
          department: e.department,
          jobTitle: e.jobTitle,
          level: e.level,
          hireDate: e.hireDate || new Date().toISOString().slice(0, 10),
          gender,
          companyName: e.location,
          employmentType: "INTERNAL",
          status: "UNASSIGNED",
        });
        write = (tx) => tx.insert(profilesTable).values(values);
      } else if (profile && choice.updateExisting) {
        if (kind === "check" && !confirmed.has(e.code)) {
          result.needCheck.push(e.code);
          continue;
        }
        const { changes, columns } = profileChanges(e, profile);
        if (!changes.length) continue;
        const full = enrichProfileBilingual({ ...profile, ...columns });
        const set = Object.fromEntries(
          Object.keys(columns).map((k) => [k, full[k]]),
        );
        write = (tx) =>
          tx
            .update(profilesTable)
            .set(set)
            .where(eq(profilesTable.id, profile.id));
      }
      if (!write) continue;

      try {
        // Own savepoint: one bad row is left out alone.
        await tenantDb.transaction(write);
        (kind === "new" ? result.added : result.updated).push(e.code);
        saved.push(e);
      } catch (err) {
        logger.warn({ err, propertyId }, "[hr-link] could not save employee");
        result.failed.push(e.code);
      }
    }

    // The department and job title lists in Settings must offer what the
    // profiles now hold, or the edit form shows them empty.
    try {
      await tenantDb.transaction((tx) =>
        autoRegisterLookups(
          tx,
          saved.map(({ department, jobTitle }) => ({ department, jobTitle })),
          propertyId,
        ),
      );
    } catch (err) {
      logger.warn({ err, propertyId }, "[hr-link] could not add lookups");
    }
  });

  // As for every other new profile. Hashing a password takes a moment each,
  // so the answer does not wait for hundreds of them.
  void (async () => {
    for (const code of result.added) {
      await ensureProfilePortalAccount(propertyId, code).catch((err) =>
        logger.warn({ err, propertyId }, "[hr-link] portal account failed"),
      );
    }
  })();

  return result;
}
