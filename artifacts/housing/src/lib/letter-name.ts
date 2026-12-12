import { transliterateFullName } from "./bilingual-name-engine";

/**
 * Full employee name for the Arabic housing (HR) letter.
 *
 * Profiles store the four-part name as firstName, lastName, thirdName,
 * fourthName, where lastName holds the SECOND name (father's name): the
 * profile form maps parts 1-4 to first, last, third, fourth. So the name
 * reads first + last + third + fourth, the same order as
 * getProfileDisplayName in @workspace/report-rows.
 */
export function letterNameAr(emp: any): string {
  const arParts = [
    emp?.firstNameAr,
    emp?.lastNameAr,
    emp?.thirdNameAr,
    emp?.fourthNameAr,
  ]
    .map((p) => String(p ?? "").trim())
    .filter(Boolean);
  if (arParts.length > 0) return arParts.join(" ");

  const nameAr = String(emp?.nameAr ?? "").trim();
  if (nameAr) return nameAr;

  const enName =
    [emp?.firstName, emp?.lastName, emp?.thirdName, emp?.fourthName]
      .map((p) => String(p ?? "").trim())
      .filter(Boolean)
      .join(" ") || String(emp?.name ?? "").trim();
  if (!enName) return "—";
  return transliterateFullName(enName, "ar") || enName;
}
