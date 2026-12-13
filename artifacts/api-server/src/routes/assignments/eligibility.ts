// Who may be given a bed, by profile status.
//
// "LEFT" is what a check-out writes on the profile: the person left housing,
// not the company. They can come back, so housing them again is allowed and
// the new stay sets them back to ACTIVE. Statuses that mean the person is no
// longer an employee of this property stay blocked.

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
  code: "PROFILE_NOT_ELIGIBLE";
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
