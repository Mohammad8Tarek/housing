// Reservation <-> stay consistency, shared by the operational reports.
//
// A reservation that is CHECKED_IN says the guest is in the building; an open
// stay (assignment ACTIVE / VACATION) is what holds the bed. When a stay was
// ended by a route that did not also close its reservation, the reservation
// stays "Checked In" while the room shows vacant and the guest is in no
// In-House list. Reports built from stays alone then hide that guest
// completely, so these helpers find such records for Overstay, Due Out &
// Departures, Room Discrepancy and Arrivals to surface.
//
// A stay belongs to a reservation when its notes carry "حجز رقم #<id>"
// (written at reservation check-in) or its resident has the reservation's
// profile code / national ID. Same rule as the server's
// lib/stale-reservations.ts.
import { comparableDate } from "./context";

const OPEN_STAY = new Set(["ACTIVE", "VACATION", "OCCUPIED_VACATION"]);

export function isOpenStay(a: any): boolean {
  return OPEN_STAY.has(String(a?.status ?? "").toUpperCase());
}

/** YYYY-MM-DD for today (local). */
export function todayISO(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Whole days from `iso` to `today` (positive when `iso` is in the past). */
export function daysPast(iso: string, today: string = todayISO()): number {
  const a = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** Reservation id written into a stay's notes at reservation check-in. */
export function reservationIdFromNotes(notes: unknown): number | null {
  const m = String(notes ?? "").match(/حجز رقم #(\d+)(?!\d)/);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const norm = (v: unknown) => String(v ?? "").trim();

export interface ReservationStayLinks {
  /** CHECKED_IN reservations with no open stay behind them. */
  checkedInWithoutStay: any[];
  /** Open stays whose own reservation is no longer CHECKED_IN. */
  staysWithClosedReservation: { stay: any; reservation: any }[];
}

/**
 * Pair reservations with the open stays that hold their beds.
 * `empMap` (profiles by id) is optional: it adds the national-ID match.
 */
export function linkReservationsToStays(
  reservations: any[],
  assignments: any[],
  empMap: Record<number, any> = {},
): ReservationStayLinks {
  const open = (assignments || []).filter(isOpenStay);
  const byNoteId = new Set<number>();
  const codes = new Set<string>();
  const nids = new Set<string>();
  for (const a of open) {
    const rid = reservationIdFromNotes(a.notes);
    if (rid) byNoteId.add(rid);
    const emp = empMap[a.profileId] || {};
    const code = norm(a.profileCode ?? emp.profileId);
    if (code) codes.add(code);
    const nid = norm(emp.nationalId);
    if (nid && !nid.includes("*")) nids.add(nid);
  }

  const resById = new Map<number, any>();
  for (const r of reservations || []) resById.set(Number(r.id), r);

  const checkedInWithoutStay = (reservations || []).filter((r: any) => {
    if (String(r.status ?? "").toUpperCase() !== "CHECKED_IN") return false;
    if (byNoteId.has(Number(r.id))) return false;
    const code = norm(r.profileCode);
    if (code && codes.has(code)) return false;
    const nid = norm(r.guestIdCardNumber);
    if (nid && nids.has(nid)) return false;
    return true;
  });

  const staysWithClosedReservation: { stay: any; reservation: any }[] = [];
  for (const a of open) {
    const rid = reservationIdFromNotes(a.notes);
    if (!rid) continue;
    const r = resById.get(rid);
    if (!r) continue;
    if (String(r.status ?? "").toUpperCase() !== "CHECKED_IN")
      staysWithClosedReservation.push({ stay: a, reservation: r });
  }

  return { checkedInWithoutStay, staysWithClosedReservation };
}

/** A CHECKED_IN reservation whose check-out date has already passed. */
export function isPastCheckOut(r: any, today: string = todayISO()): boolean {
  const out = comparableDate(r?.checkOutDate);
  return Boolean(out) && out < today;
}

export type ReservationOverdue = "PAST_CHECK_OUT" | "PAST_ARRIVAL" | null;

/**
 * Why a reservation is overdue, by its dates: still CHECKED_IN after its
 * check-out date, or still UPCOMING after its arrival date. A past arrival
 * must not read as a current one.
 */
export function reservationOverdue(
  r: any,
  today: string = todayISO(),
): ReservationOverdue {
  const st = String(r?.status ?? "").toUpperCase();
  if (st === "CHECKED_IN" && isPastCheckOut(r, today)) return "PAST_CHECK_OUT";
  if (st === "UPCOMING") {
    const cin = comparableDate(r?.checkInDate);
    if (cin && cin < today) return "PAST_ARRIVAL";
  }
  return null;
}

export function reservationOverdueLabel(
  kind: ReservationOverdue,
  ar: boolean,
): string {
  if (kind === "PAST_CHECK_OUT")
    return ar
      ? "متأخر: تعدّى تاريخ المغادرة وما زال مسكّناً بالحجز"
      : "Overdue: past check-out, still Checked In";
  if (kind === "PAST_ARRIVAL")
    return ar
      ? "متأخر: تعدّى تاريخ الوصول ولم يتم التسكين"
      : "Overdue: arrival date passed, not checked in";
  return "";
}

/** Label for a CHECKED_IN reservation that holds no bed. */
export function noStayLabel(ar: boolean): string {
  return ar
    ? "الحجز (تم التسكين) بدون سرير / إقامة نشطة"
    : "Reservation Checked In, no bed / active stay";
}
