// Helpers shared by the dashboard route modules.
import { sql } from "drizzle-orm";
import {
  ACTIVE_TICKET_STATUSES,
  OPEN_TICKET_STATUSES,
} from "@workspace/report-rows";

// ─── Helper: safe count query ──────────────────────────────────────────────
export async function safeCount(
  queryFn: () => Promise<{ count: number }[]>,
): Promise<number> {
  try {
    const [row] = await queryFn();
    return Number(row?.count ?? 0);
  } catch {
    return 0;
  }
}

// ─── Helper: safe select query ─────────────────────────────────────────────
export async function safeSelect<T>(
  queryFn: () => Promise<T[]>,
  fallback: T[] = [],
): Promise<T[]> {
  try {
    return await queryFn();
  } catch {
    return fallback;
  }
}

export function statusEq(column: any, status: string) {
  return sql`lower(${column}) = ${status.toLowerCase()}`;
}

const statusIn = (column: any, statuses: readonly string[]) =>
  sql`lower(${column}) IN (${sql.join(
    statuses.map((s) => sql`${s}`),
    sql`, `,
  )})`;

/** Tickets nobody has started yet, older "pending" ones included. */
export const openTicketsSql = (column: any) =>
  statusIn(column, OPEN_TICKET_STATUSES);

/** Tickets that are not finished: waiting or in progress. */
export const activeTicketsSql = (column: any) =>
  statusIn(column, ACTIVE_TICKET_STATUSES);
