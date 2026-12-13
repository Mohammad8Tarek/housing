// Mirrors api-server/src/lib/reactivation.ts: statuses that mean the person
// left the company, which "back to work" can set back to ACTIVE.
export const REACTIVATABLE_STATUSES = [
  "DEPARTED",
  "TERMINATED",
  "RESIGNED",
  "INACTIVE",
] as const;

export function canReactivateStatus(
  status: string | null | undefined,
): boolean {
  return (REACTIVATABLE_STATUSES as readonly string[]).includes(
    String(status ?? "")
      .trim()
      .toUpperCase(),
  );
}
