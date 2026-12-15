// How a stay ended, in the words the screens and reports use.
//
// The database keeps its old status values (a moved stay is stored as
// TRANSFERRED). For people that one word hid two different things, so it is
// shown as:
//   - Room Move      (نقل غرفة)  : moved to another room in the same hotel
//   - Property Move  (نقل فندق)  : moved to another hotel
// A move to another hotel is recognised by its note ("تم النقل إلى فندق ...")
// or by the room-move record the move wrote (reason code CROSS_PROPERTY_*).

export type StayMovement =
  | "ACTIVE"
  | "ROOM_MOVE"
  | "PROPERTY_MOVE"
  | "CHECKED_OUT"
  | "CANCELLED"
  | "VACATION"
  | "OTHER";

export const STAY_MOVEMENT_LABELS: Record<
  StayMovement,
  { ar: string; en: string }
> = {
  ACTIVE: { ar: "ساكن حالياً", en: "In House" },
  ROOM_MOVE: { ar: "نقل غرفة", en: "Room Move" },
  PROPERTY_MOVE: { ar: "نقل فندق", en: "Property Move" },
  CHECKED_OUT: { ar: "مغادرة", en: "Checked Out" },
  CANCELLED: { ar: "ملغي", en: "Cancelled" },
  VACATION: { ar: "إجازة", en: "Vacation" },
  OTHER: { ar: "أخرى", en: "Other" },
};

const PROPERTY_MOVE_NOTE =
  /النقل إلى فندق|نقل بين الفنادق|to hotel|cross[- ]?property/i;

/** True when a moved stay went to another hotel. */
export function isPropertyMove(stay: {
  notes?: string | null;
  moveReasonCode?: string | null;
}): boolean {
  if (String(stay.moveReasonCode ?? "").startsWith("CROSS_PROPERTY")) {
    return true;
  }
  return PROPERTY_MOVE_NOTE.test(String(stay.notes ?? ""));
}

/** Classify one stay (an assignment row). */
export function stayMovement(stay: {
  status?: string | null;
  notes?: string | null;
  moveReasonCode?: string | null;
}): StayMovement {
  const s = String(stay.status ?? "").toUpperCase();
  if (s === "ACTIVE") return "ACTIVE";
  if (s === "TRANSFERRED" || s === "MOVED") {
    return isPropertyMove(stay) ? "PROPERTY_MOVE" : "ROOM_MOVE";
  }
  if (s === "CHECKED_OUT" || s === "ENDED" || s === "LEFT" || s === "COMPLETED")
    return "CHECKED_OUT";
  if (s === "CANCELLED") return "CANCELLED";
  if (s === "VACATION" || s === "OCCUPIED_VACATION") return "VACATION";
  return "OTHER";
}

export function stayMovementLabel(
  stay: Parameters<typeof stayMovement>[0],
  ar: boolean,
): string {
  const l = STAY_MOVEMENT_LABELS[stayMovement(stay)];
  return ar ? l.ar : l.en;
}

/**
 * Label for a profile status. TRANSFERRED on a profile means the person was
 * moved to another hotel, so it reads "Property Move".
 */
export function profileStatusMoveLabel(
  status: string | null | undefined,
  ar: boolean,
): string | null {
  return String(status ?? "").toUpperCase() === "TRANSFERRED"
    ? ar
      ? STAY_MOVEMENT_LABELS.PROPERTY_MOVE.ar
      : STAY_MOVEMENT_LABELS.PROPERTY_MOVE.en
    : null;
}

/** Strip the route prefix a property move adds to its reason. */
function cleanMoveReason(reason: string | null | undefined): string {
  const r = String(reason ?? "").trim();
  if (!r) return "";
  const parts = r.split(" | ");
  if (parts.length > 1 && /^نقل بين الفنادق/.test(parts[0])) {
    return parts.slice(1).join(" | ").trim();
  }
  return /^نقل بين الفنادق/.test(r) ? "" : r;
}

/**
 * The reasons recorded for one stay, one readable line: the written reason
 * for breaking the housing policy, the reason for a move, and the reason for
 * the check-out. Empty when none was recorded (older records).
 */
export function stayReasons(
  stay: {
    status?: string | null;
    notes?: string | null;
    hasPolicyException?: boolean | null;
    policyExceptionReason?: string | null;
    checkOutReason?: string | null;
    moveReason?: string | null;
    moveReasonCode?: string | null;
  },
  ar: boolean,
): string {
  const out: string[] = [];
  const policy = String(stay.policyExceptionReason ?? "").trim();
  if (policy) out.push(`${ar ? "مخالفة السياسة" : "Policy"}: ${policy}`);
  const kind = stayMovement(stay);
  const checkout = String(stay.checkOutReason ?? "").trim();
  if (kind === "ROOM_MOVE" || kind === "PROPERTY_MOVE") {
    // A move keeps its reason on the room-move record and, from now on, in
    // the stay's check-out reason; older moves only in the note.
    let move = cleanMoveReason(stay.moveReason) || cleanMoveReason(checkout);
    if (!move) {
      const m = String(stay.notes ?? "").match(/السبب:\s*([^|]+)/);
      move = m ? m[1].trim() : "";
    }
    if (move) {
      const label = STAY_MOVEMENT_LABELS[kind];
      out.push(`${ar ? label.ar : label.en}: ${move}`);
    }
  } else if (checkout) {
    out.push(`${ar ? "المغادرة" : "Check-out"}: ${checkout}`);
  }
  return out.join(" | ");
}
