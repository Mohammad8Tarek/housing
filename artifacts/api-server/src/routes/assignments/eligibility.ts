// Who may be given a bed, by profile status.
//
// "LEFT" is what a check-out writes on the profile: the person left housing,
// not the company. They can come back, so housing them again is allowed and
// the new stay sets them back to ACTIVE. Statuses that mean the person is no
// longer an employee of this property stay blocked.
//
// "TRANSFERRED" is this hotel's old profile of someone who moved to another
// one. When they come back they may be housed here again, but only once it is
// clear that they left the other hotel (see returnToOldHotel).
import type { ProfileElsewhere } from "../../lib/stay-elsewhere.js";

const BLOCKED_STATUSES: Record<string, { ar: string; en: string }> = {
  TRANSFERRED: {
    ar: "منقول لفندق آخر",
    en: "transferred to another property",
  },
  TERMINATED: { ar: "انتهت خدمته", en: "terminated" },
  // HR sync writes DEPARTED when the employee leaves the company.
  DEPARTED: { ar: "غادر الشركة", en: "left the company" },
  RESIGNED: { ar: "مستقيل", en: "resigned" },
  ARCHIVED: { ar: "ملفه مؤرشف", en: "archived" },
};

export type HousingBlock = {
  error: string;
  errorEn: string;
  code: "PROFILE_NOT_ELIGIBLE" | "PROFILE_IN_OTHER_PROPERTY";
  status: 409;
};

/** Refusal for a profile that may not be housed, or null when it may. */
export function profileHousingBlock(
  status: string | null | undefined,
): HousingBlock | null {
  const key = String(status ?? "")
    .trim()
    .toUpperCase();
  const label = BLOCKED_STATUSES[key];
  if (!label) return null;
  return {
    error: `لا يمكن تسكين هذا الموظف لأن حالته (${label.ar}).`,
    errorEn: `This employee cannot be housed: ${label.en}.`,
    code: "PROFILE_NOT_ELIGIBLE",
    status: 409,
  };
}

export function isTransferredAway(status: string | null | undefined): boolean {
  return (
    String(status ?? "")
      .trim()
      .toUpperCase() === "TRANSFERRED"
  );
}

/**
 * Whether someone may be housed again in a hotel they were transferred away
 * from, by their profiles in the other hotels. The caller has already checked
 * that they have no stay anywhere else.
 *
 * - Left the company: refused.
 * - Still on another hotel's list without having checked out of its housing:
 *   refused; the user picks them from that hotel, which asks what to do with
 *   the profile there.
 * - Checked out of the other hotel's housing (LEFT): allowed; `from` is that
 *   profile, the one with the latest details.
 * - No live profile anywhere else: allowed.
 */
export function returnToOldHotel(
  elsewhere: readonly ProfileElsewhere[],
): { block: HousingBlock } | { from: ProfileElsewhere | null } {
  const live = elsewhere.filter((p) => !isTransferredAway(p.status));
  for (const p of live) {
    const block = profileHousingBlock(p.status);
    if (block) return { block };
  }
  const busy = live.find((p) => p.status.trim().toUpperCase() !== "LEFT");
  if (busy) {
    return {
      block: {
        error: `ملف الموظف الحالي في ${busy.propertyName}. اختار الفندق ده في البحث عن الموظف، وبعدين سكّنه هنا.`,
        errorEn: `This employee's current profile is at ${busy.propertyName}. Choose that hotel when searching for the employee, then house them here.`,
        code: "PROFILE_IN_OTHER_PROPERTY",
        status: 409,
      },
    };
  }
  return { from: live[0] ?? null };
}
