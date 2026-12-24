// Push notifications to a resident when their own stay changes:
//   - checked in to a room (new stay);
//   - moved to another room or bed, or to another hotel;
//   - checked out.
// Each notification goes to that one resident's devices only (by profile id,
// inside the property's tenant; a move between hotels reaches the devices of
// the person's profile in both), and only to devices the resident opted in on
// (browser permission for web push, OS permission for the Android app).
// Never throws: a notification failure must not affect the housing change.
import { logger } from "./logger.js";
import {
  sendPushToPerson,
  sendPushToProfiles,
  type PushPayload,
} from "../routes/push-notifications.js";

export type StayEvent =
  | {
      kind: "check_in";
      roomNumber?: string | number | null;
      bedNumber?: string | number | null;
      buildingName?: string | null;
      /** Set when the person came from another hotel. */
      hotelName?: string | null;
    }
  | {
      kind: "transfer";
      roomNumber?: string | number | null;
      bedNumber?: string | number | null;
      buildingName?: string | null;
      fromRoomNumber?: string | number | null;
      /** Set when the move is to another hotel. */
      hotelName?: string | null;
    }
  | { kind: "check_out"; roomNumber?: string | number | null };

const MY_ROOM_URL = "/dashboard?tab=my-room";

function clean(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v).trim();
  // Callers use "?" as a placeholder for an unknown room number.
  return s === "?" ? "" : s;
}

function placeEn(e: {
  roomNumber?: string | number | null;
  bedNumber?: string | number | null;
  buildingName?: string | null;
  hotelName?: string | null;
}): string {
  const parts: string[] = [];
  const room = clean(e.roomNumber);
  const bed = clean(e.bedNumber);
  const bld = clean(e.buildingName);
  const hotel = clean(e.hotelName);
  if (hotel) parts.push(hotel);
  if (room) parts.push(`Room ${room}`);
  if (bed) parts.push(`bed ${bed}`);
  if (bld) parts.push(bld);
  return parts.join(", ");
}

function placeAr(e: {
  roomNumber?: string | number | null;
  bedNumber?: string | number | null;
  buildingName?: string | null;
  hotelName?: string | null;
}): string {
  const parts: string[] = [];
  const room = clean(e.roomNumber);
  const bed = clean(e.bedNumber);
  const bld = clean(e.buildingName);
  const hotel = clean(e.hotelName);
  if (hotel) parts.push(hotel);
  if (room) parts.push(`غرفة ${room}`);
  if (bed) parts.push(`سرير ${bed}`);
  if (bld) parts.push(bld);
  return parts.join("، ");
}

/** The notification text for a stay change (pure, for tests). */
export function buildStayNotification(
  profileId: number,
  event: StayEvent,
): PushPayload {
  // One tag per resident: a newer stay notification replaces an older one.
  const tag = `stay-${profileId}`;
  // After a hotel change the phone is still signed in at the old hotel, where
  // My Room is empty: open the home page instead.
  const url =
    event.kind !== "check_out" && clean(event.hotelName)
      ? "/dashboard"
      : MY_ROOM_URL;

  if (event.kind === "check_in") {
    const en = placeEn(event);
    const ar = placeAr(event);
    return {
      title: "Your housing is ready",
      titleAr: "تم تسكينك 🏠",
      body: en
        ? `You were checked in to ${en}.`
        : "You were checked in to a room.",
      bodyAr: ar ? `تم تسكينك في ${ar}.` : "تم تسكينك في غرفة.",
      url,
      tag,
    };
  }

  if (event.kind === "transfer") {
    const en = placeEn(event);
    const ar = placeAr(event);
    const from = clean(event.fromRoomNumber);
    const newHotel = clean(event.hotelName) !== "";
    const sameRoom =
      !newHotel && from !== "" && from === clean(event.roomNumber);
    return {
      title: newHotel
        ? "You moved to another hotel"
        : sameRoom
          ? "Your bed changed"
          : "Your room changed",
      titleAr: newHotel
        ? "تم نقلك لفندق تاني"
        : sameRoom
          ? "تم تغيير سريرك"
          : "تم نقلك لغرفة جديدة",
      body: en ? `You now stay in ${en}.` : "Your room assignment changed.",
      bodyAr: ar ? `سكنك الجديد: ${ar}.` : "تم تغيير مكان سكنك.",
      url,
      tag,
    };
  }

  const room = clean(event.roomNumber);
  return {
    title: "You were checked out",
    titleAr: "تم تسجيل مغادرتك",
    body: room
      ? `Your stay in Room ${room} has ended.`
      : "Your housing stay has ended.",
    bodyAr: room ? `انتهى تسكينك في غرفة ${room}.` : "انتهى تسكينك.",
    url: "/dashboard",
    tag,
  };
}

/**
 * Notify one resident about a change to their own stay. Fire-and-forget:
 * callers do `void notifyResidentStay(...)`; errors are logged, never thrown.
 */
export async function notifyResidentStay(
  propertyId: number | null | undefined,
  profileId: number | null | undefined,
  event: StayEvent,
): Promise<void> {
  const pid = Number(propertyId);
  const prof = Number(profileId);
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (!Number.isInteger(prof) || prof <= 0) return;
  try {
    await sendPushToProfiles(pid, [prof], buildStayNotification(prof, event));
  } catch (err) {
    logger.warn(
      { err, propertyId: pid, kind: event.kind },
      "[push] resident stay notification failed",
    );
  }
}

/**
 * Notify a resident whose stay is now in another hotel. The devices are
 * registered under the hotel they signed in at, so both profiles are tried.
 * Fire-and-forget, like notifyResidentStay.
 */
export async function notifyResidentHotelChange(
  from: { propertyId: number; profileId: number },
  to: { propertyId: number; profileId: number },
  event: Extract<StayEvent, { kind: "check_in" | "transfer" }>,
): Promise<void> {
  try {
    await sendPushToPerson(
      [from, to],
      buildStayNotification(to.profileId, event),
    );
  } catch (err) {
    logger.warn(
      { err, propertyId: to.propertyId, kind: event.kind },
      "[push] hotel change notification failed",
    );
  }
}
