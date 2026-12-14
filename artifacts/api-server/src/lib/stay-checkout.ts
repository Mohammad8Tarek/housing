// One checkout for a resident's stay (AGENTS.md Rule 5), shared by
// POST /assignments/:id/checkout and PATCH /reservations/:id/checkout so both
// close the same things in the same transaction:
//   - the assignment becomes CHECKED_OUT (only if it is still open),
//   - the room's occupancy is recounted and it is flagged for cleaning,
//   - the profile becomes LEFT,
//   - the reservation it came from (if any) becomes COMPLETED.
//
// Lock order is assignment -> room -> reservation. Every caller must keep it
// so two checkouts of the same stay wait for each other instead of
// deadlocking, and the second one sees the stay already closed (409).
import type { db } from "@workspace/db";
import {
  assignmentsTable,
  profilesTable,
  reservationsTable,
  roomsTable,
} from "@workspace/db";
import { and, count, desc, eq, not, sql } from "drizzle-orm";
import { roomStatusAfterDeparture } from "./room-status.js";

/** The transaction handle withTenant passes to its callback. */
export type TenantDb = typeof db;

/** Assignment statuses that still hold a bed. */
export const OPEN_STAY_STATUSES = [
  "ACTIVE",
  "VACATION",
  "OCCUPIED_VACATION",
] as const;

const openStaySql = (col: typeof assignmentsTable.status) =>
  sql`upper(${col}) IN ('ACTIVE', 'VACATION', 'OCCUPIED_VACATION')`;

export function isOpenStayStatus(status: string | null | undefined): boolean {
  return (OPEN_STAY_STATUSES as readonly string[]).includes(
    String(status ?? "").toUpperCase(),
  );
}

/**
 * Reservation id written into an assignment's notes at reservation check-in
 * ("حجز رقم #12 - ..."). Transfers keep the notes, so it survives a move.
 */
export function reservationIdFromNotes(
  notes: string | null | undefined,
): number | null {
  const m = String(notes ?? "").match(/حجز رقم #(\d+)(?!\d)/);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Notes after appending checkout notes (same format as before). */
export function combineCheckoutNotes(
  existing: string | null | undefined,
  extra: string | null | undefined,
): string {
  if (!extra) return existing || "";
  return `${existing ? `${existing} | ` : ""}${extra}`;
}

export type StayCheckoutResult =
  | {
      ok: true;
      assignment: typeof assignmentsTable.$inferSelect;
      room: typeof roomsTable.$inferSelect | null;
      /** The reservation closed with this stay, if it came from one. */
      reservation: typeof reservationsTable.$inferSelect | null;
    }
  | { ok: false; status: 404; code: "ASSIGNMENT_NOT_FOUND" }
  | {
      ok: false;
      status: 409;
      code: "ASSIGNMENT_NOT_ACTIVE";
      currentStatus: string;
    };

/**
 * Check out one assignment. Must run inside the caller's tenant transaction.
 * The assignment row is locked first, so a second concurrent checkout of the
 * same stay waits and then gets ASSIGNMENT_NOT_ACTIVE instead of decrementing
 * the room twice.
 */
export async function checkoutStayInTx(
  tenantDb: TenantDb,
  opts: {
    assignmentId: number;
    checkOutDate: string;
    reason: string;
    notes?: string | null;
    /** Reservation to complete; defaults to the one named in the notes. */
    reservationId?: number | null;
  },
): Promise<StayCheckoutResult> {
  const [current] = await tenantDb
    .select()
    .from(assignmentsTable)
    .where(eq(assignmentsTable.id, opts.assignmentId))
    .limit(1)
    .for("update");
  if (!current)
    return { ok: false, status: 404, code: "ASSIGNMENT_NOT_FOUND" } as const;
  if (!isOpenStayStatus(current.status)) {
    return {
      ok: false,
      status: 409,
      code: "ASSIGNMENT_NOT_ACTIVE",
      currentStatus: current.status,
    } as const;
  }

  const [lockedRoom] = await tenantDb
    .select()
    .from(roomsTable)
    .where(eq(roomsTable.id, current.roomId))
    .limit(1)
    .for("update");

  const [updated] = await tenantDb
    .update(assignmentsTable)
    .set({
      status: "CHECKED_OUT",
      checkOutDate: opts.checkOutDate,
      checkOutReason: opts.reason,
      notes: combineCheckoutNotes(current.notes, opts.notes),
    })
    .where(
      and(
        eq(assignmentsTable.id, current.id),
        openStaySql(assignmentsTable.status),
      ),
    )
    .returning();
  if (!updated) {
    // Unreachable while the row lock is held; kept as a guard.
    return {
      ok: false,
      status: 409,
      code: "ASSIGNMENT_NOT_ACTIVE",
      currentStatus: current.status,
    } as const;
  }

  let room = lockedRoom ?? null;
  if (lockedRoom) {
    const others = and(
      eq(assignmentsTable.roomId, lockedRoom.id),
      openStaySql(assignmentsTable.status),
      not(eq(assignmentsTable.id, current.id)),
    );
    const [remainingCount] = await tenantDb
      .select({ count: count() })
      .from(assignmentsTable)
      .where(others);
    const newOcc = current.isEntireRoom
      ? 0
      : Number(remainingCount?.count ?? 0);
    let nextRoomStatus: string = roomStatusAfterDeparture(newOcc);

    if (newOcc > 0) {
      // Everyone left in the room on vacation: the room shows that.
      const remaining = await tenantDb
        .select({ status: profilesTable.status })
        .from(assignmentsTable)
        .leftJoin(
          profilesTable,
          eq(assignmentsTable.profileId, profilesTable.id),
        )
        .where(others);
      if (
        remaining.length > 0 &&
        remaining.every((r) => r.status?.toUpperCase() === "VACATION")
      ) {
        nextRoomStatus = "occupied_vacation";
      }
    }

    const [roomAfter] = await tenantDb
      .update(roomsTable)
      .set({ currentOccupancy: newOcc, status: nextRoomStatus })
      .where(eq(roomsTable.id, lockedRoom.id))
      .returning();
    room = roomAfter ?? lockedRoom;
  }

  // Workflow: a checked-out profile becomes "LEFT" (شيكاوت).
  if (current.profileId) {
    await tenantDb
      .update(profilesTable)
      .set({ status: "LEFT" })
      .where(eq(profilesTable.id, current.profileId));
  }

  // The reservation this stay came from is finished too (only while it is
  // still CHECKED_IN, so a cancelled or completed one is never rewritten).
  let reservation: typeof reservationsTable.$inferSelect | null = null;
  const reservationId =
    opts.reservationId ?? reservationIdFromNotes(current.notes);
  if (reservationId) {
    const [done] = await tenantDb
      .update(reservationsTable)
      .set({ status: "COMPLETED", checkOutDate: opts.checkOutDate })
      .where(
        and(
          eq(reservationsTable.id, reservationId),
          eq(reservationsTable.status, "CHECKED_IN"),
        ),
      )
      .returning();
    reservation = done ?? null;
  }

  return { ok: true, assignment: updated, room, reservation };
}

/**
 * The open assignment a checked-in reservation created: the one whose notes
 * carry "حجز رقم #<id>", else the guest's open stay in the reservation's room.
 */
export async function findReservationStayId(
  tenantDb: TenantDb,
  reservation: Pick<
    typeof reservationsTable.$inferSelect,
    "id" | "roomId" | "profileCode" | "guestIdCardNumber"
  >,
): Promise<number | null> {
  const [byNote] = await tenantDb
    .select({ id: assignmentsTable.id })
    .from(assignmentsTable)
    .where(
      and(
        openStaySql(assignmentsTable.status),
        sql`${assignmentsTable.notes} ~ ${`حجز رقم #${reservation.id}([^0-9]|$)`}`,
      ),
    )
    .orderBy(desc(assignmentsTable.id))
    .limit(1);
  if (byNote) return byNote.id;

  if (!reservation.roomId) return null;
  const code = String(reservation.profileCode ?? "").trim();
  const nid = String(reservation.guestIdCardNumber ?? "").trim();
  if (!code && !nid) return null;
  const [byGuest] = await tenantDb
    .select({ id: assignmentsTable.id })
    .from(assignmentsTable)
    .innerJoin(profilesTable, eq(assignmentsTable.profileId, profilesTable.id))
    .where(
      and(
        eq(assignmentsTable.roomId, reservation.roomId),
        openStaySql(assignmentsTable.status),
        code
          ? eq(profilesTable.profileId, code)
          : eq(profilesTable.nationalId, nid),
      ),
    )
    .orderBy(desc(assignmentsTable.id))
    .limit(1);
  return byGuest?.id ?? null;
}
