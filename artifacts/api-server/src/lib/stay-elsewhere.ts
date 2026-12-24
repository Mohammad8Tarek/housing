// One person, one hotel at a time. Before a new stay is created in one
// property, look for an ACTIVE stay of the same person in any other property
// (matched by staff code, national ID, or the profile row itself when the
// request names the hotel it came from). If there is one, the placement is
// refused: the user checks the person out of that room first. The deliberate
// move between hotels (In-House → move) is a separate action and is not
// affected.
import {
  db,
  withTenant,
  assignmentsTable,
  profilesTable,
  propertiesTable,
  roomsTable,
} from "@workspace/db";
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { logger } from "./logger.js";

export interface StayElsewhere {
  propertyId: number;
  propertyName: string;
  roomNumber: string;
  bedNumber: number | null;
}

export interface PersonKeys {
  /** National ID / passport. */
  nationalId?: string | null;
  /** Staff code (profiles.profileId). */
  staffCode?: string | null;
  /** Profile row id inside `rowPropertyId`, when known. */
  rowId?: number | null;
  rowPropertyId?: number | null;
}

const clean = (v: unknown): string =>
  typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();

/** True when there is something to match the person by. */
export function hasPersonKeys(keys: PersonKeys): boolean {
  return Boolean(
    clean(keys.nationalId) ||
    clean(keys.staffCode) ||
    (keys.rowId && keys.rowPropertyId),
  );
}

/** The refusal sent back to the screen. */
export function stayElsewhereRefusal(stay: StayElsewhere): {
  error: string;
  errorEn: string;
  code: "ACTIVE_STAY_IN_OTHER_PROPERTY";
  otherProperty: StayElsewhere;
} {
  const bedAr = stay.bedNumber ? ` سرير ${stay.bedNumber}` : "";
  const bedEn = stay.bedNumber ? `, bed ${stay.bedNumber}` : "";
  return {
    error: `الموظف ساكن حالياً في ${stay.propertyName}، غرفة ${stay.roomNumber}${bedAr}. اعمله خروج من الغرفة دي الأول، وبعدين سكّنه هنا.`,
    errorEn: `This employee is still housed at ${stay.propertyName}, room ${stay.roomNumber}${bedEn}. Check them out of that room first, then assign them here.`,
    code: "ACTIVE_STAY_IN_OTHER_PROPERTY",
    otherProperty: stay,
  };
}

/** The person's ACTIVE stay in a property other than `currentPropertyId`, if any. */
export async function findActiveStayInOtherProperty(
  currentPropertyId: number,
  keys: PersonKeys,
): Promise<StayElsewhere | null> {
  if (!hasPersonKeys(keys)) return null;
  const nationalId = clean(keys.nationalId);
  const staffCode = clean(keys.staffCode);

  const properties = await db
    .select({ id: propertiesTable.id, name: propertiesTable.name })
    .from(propertiesTable)
    .where(ne(propertiesTable.id, currentPropertyId));

  for (const prop of properties) {
    try {
      const found = await withTenant(prop.id, async (tenantDb) => {
        const conds = [];
        if (nationalId) conds.push(eq(profilesTable.nationalId, nationalId));
        if (staffCode) conds.push(eq(profilesTable.profileId, staffCode));
        if (keys.rowId && keys.rowPropertyId === prop.id) {
          conds.push(eq(profilesTable.id, keys.rowId));
        }
        if (conds.length === 0) return null;
        const people = await tenantDb
          .select({ id: profilesTable.id })
          .from(profilesTable)
          .where(or(...conds));
        if (people.length === 0) return null;
        const [stay] = await tenantDb
          .select({
            roomId: assignmentsTable.roomId,
            bedNumber: assignmentsTable.bedNumber,
            roomNumber: roomsTable.roomNumber,
          })
          .from(assignmentsTable)
          .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
          .where(
            and(
              inArray(
                assignmentsTable.profileId,
                people.map((p: any) => Number(p.id)),
              ),
              eq(assignmentsTable.status, "ACTIVE"),
            ),
          )
          .limit(1);
        return stay ?? null;
      });
      if (found) {
        return {
          propertyId: prop.id,
          propertyName: prop.name || `Hotel #${prop.id}`,
          roomNumber: String(found.roomNumber ?? found.roomId ?? "?"),
          bedNumber:
            found.bedNumber == null ? null : Number(found.bedNumber) || null,
        };
      }
    } catch (err) {
      // A property whose schema can't be read is skipped, as elsewhere.
      logger.warn(
        { err, propertyId: prop.id },
        "[stay-elsewhere] could not check property",
      );
    }
  }
  return null;
}

export interface ProfileElsewhere {
  propertyId: number;
  propertyName: string;
  /** Profile row id inside `propertyId`. */
  id: number;
  status: string;
}

/** The person's profiles in every property other than `currentPropertyId`. */
export async function findProfilesInOtherProperties(
  currentPropertyId: number,
  keys: Pick<PersonKeys, "nationalId" | "staffCode">,
): Promise<ProfileElsewhere[]> {
  const nationalId = clean(keys.nationalId);
  const staffCode = clean(keys.staffCode);
  const conds = [
    ...(nationalId ? [eq(profilesTable.nationalId, nationalId)] : []),
    ...(staffCode ? [eq(profilesTable.profileId, staffCode)] : []),
  ];
  if (conds.length === 0) return [];
  const properties = await db
    .select({ id: propertiesTable.id, name: propertiesTable.name })
    .from(propertiesTable)
    .where(ne(propertiesTable.id, currentPropertyId));
  const found: ProfileElsewhere[] = [];
  for (const prop of properties) {
    try {
      const rows = await withTenant(prop.id, (tenantDb) =>
        tenantDb
          .select({ id: profilesTable.id, status: profilesTable.status })
          .from(profilesTable)
          .where(or(...conds)),
      );
      for (const r of rows)
        found.push({
          propertyId: prop.id,
          propertyName: prop.name || `Hotel #${prop.id}`,
          id: Number(r.id),
          status: String(r.status ?? ""),
        });
    } catch (err) {
      logger.warn(
        { err, propertyId: prop.id },
        "[stay-elsewhere] could not look for the profile in property",
      );
    }
  }
  return found;
}
