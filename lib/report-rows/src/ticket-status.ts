// The four ticket tabs and the statuses each one holds. The database allows
// more statuses than there are tabs ("pending" on older resident tickets), and
// a ticket whose status has no tab would show in none of them.
export const TICKET_TAB_STATUSES = {
  open: ["open", "pending", "escalated"],
  in_progress: ["in_progress"],
  resolved: ["resolved", "completed"],
  closed: ["closed", "cancelled"],
} as const;

export type TicketTab = keyof typeof TICKET_TAB_STATUSES;

/** Reported and not started yet. */
export const OPEN_TICKET_STATUSES: readonly string[] = TICKET_TAB_STATUSES.open;

/** Reported and not finished yet. */
export const ACTIVE_TICKET_STATUSES: readonly string[] = [
  ...TICKET_TAB_STATUSES.open,
  ...TICKET_TAB_STATUSES.in_progress,
];

/** The tab a ticket belongs to; an unknown status counts as open. */
export function ticketTab(status: string | null | undefined): TicketTab {
  const s = String(status ?? "")
    .trim()
    .toLowerCase();
  for (const [tab, statuses] of Object.entries(TICKET_TAB_STATUSES)) {
    if ((statuses as readonly string[]).includes(s)) return tab as TicketTab;
  }
  return "open";
}

/** A status filter ("open" or "open,in_progress") as the statuses it covers. */
export function ticketStatusesForFilter(filter: string): string[] {
  const out = new Set<string>();
  for (const part of filter.split(",")) {
    const s = part.trim();
    if (!s) continue;
    const tab = TICKET_TAB_STATUSES[s as TicketTab] as
      | readonly string[]
      | undefined;
    for (const status of tab ?? [s]) out.add(status);
  }
  return [...out];
}
