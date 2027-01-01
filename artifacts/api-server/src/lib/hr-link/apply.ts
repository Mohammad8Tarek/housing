/**
 * hr-link/apply.ts — saves reviewed HR employees as profiles of one property:
 * adds the new ones and updates the ones already here, matched on the employee
 * number. It never changes a profile's status, stay or room, never removes
 * anyone, and replaces personal data typed in Housing (national ID, mobile,
 * gender...) only for the employees the person chose.
 */
import { eq, sql } from "drizzle-orm";
import { profilesTable, withTenant } from "@workspace/db";
import { enrichProfileBilingual } from "../bilingual-translator.js";
import { shrinkImageDataUrl } from "../image-resize.js";
import { autoRegisterLookups } from "../hr-sync/lookups.js";
import { logger } from "../logger.js";
import { ensureProfilePortalAccount } from "../portal-accounts.js";
import {
  hrNameColumns,
  hrPersonalColumns,
  idOwnerFinder,
  profileChanges,
  profileFinder,
  reviewRow,
  type Gender,
  type HrEmployee,
} from "./employees.js";
import { todayISO } from "@workspace/dates";

export interface ApplyChoice {
  /** Only these employee numbers; every employee when left out. */
  codes?: string[];
  addNew: boolean;
  updateExisting: boolean;
  /** Same number, different name: update these anyway. */
  confirmedCodes: string[];
  /** Personal data typed here differs from HR: take HR's for these. */
  takeHrCodes: string[];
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
  /** New number, but the national ID is already on another profile. */
  duplicates: string[];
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
    duplicates: [],
    failed: [],
  };
  const wanted = choice.codes ? new Set(choice.codes) : null;
  const confirmed = new Set(choice.confirmedCodes);
  const takeHr = new Set(choice.takeHrCodes);

  await withTenant(propertyId, async (tenantDb) => {
    // A second press waits for the first and then finds nothing left to do.
    await tenantDb.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('hr_link'), ${propertyId})`,
    );
    const profiles = await tenantDb.select().from(profilesTable);
    const find = profileFinder(profiles);
    const findIdOwner = idOwnerFinder(profiles);
    const idsAdded = new Set<string>();
    const saved: HrEmployee[] = [];

    for (const e of employees) {
      if (wanted && !wanted.has(e.code)) continue;
      const profile = find(e.code);
      const row = reviewRow(e, profile, findIdOwner(e, profile));
      const { kind } = row;

      let write: ((tx: any) => Promise<unknown>) | null = null;
      if (
        choice.addNew &&
        (kind === "duplicate" ||
          (kind === "new" && idsAdded.has(row.nationalId)))
      ) {
        result.duplicates.push(e.code);
        continue;
      }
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
          ...hrPersonalColumns(e),
          photoUrl: (await shrinkImageDataUrl(e.photo)) || null,
          department: e.department,
          jobTitle: e.jobTitle,
          level: e.level,
          hireDate: e.hireDate || todayISO(),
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
        const { columns } = profileChanges(row, profile, takeHr.has(e.code));
        if (!Object.keys(columns).length) continue;
        if (columns.photoUrl)
          columns.photoUrl = await shrinkImageDataUrl(columns.photoUrl);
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
        if (row.nationalId) idsAdded.add(row.nationalId);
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
