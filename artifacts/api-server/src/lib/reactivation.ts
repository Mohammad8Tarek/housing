// "Back to work" for an employee who left the company and was rehired.
//
// HR sync marks a leaver DEPARTED, and housing refuses that status. When the
// person comes back and HR sync doesn't bring them back as working, someone
// with profiles.reactivate sets the profile to ACTIVE so they can be housed
// again. TRANSFERRED is left out on purpose: that person belongs to another
// property and should come back through a transfer, not a status flip.

export const REACTIVATABLE_STATUSES = [
  "DEPARTED",
  "TERMINATED",
  "RESIGNED",
  "INACTIVE",
] as const;

export function normalizeStatus(status: string | null | undefined): string {
  return String(status ?? "")
    .trim()
    .toUpperCase();
}

/** True when the profile's status means the person left the company. */
export function canReactivateStatus(
  status: string | null | undefined,
): boolean {
  return (REACTIVATABLE_STATUSES as readonly string[]).includes(
    normalizeStatus(status),
  );
}
