// Room / bed history: every stay in a room (or building, or for one person),
// with the person's name, the move type in the words people use (Room Move /
// Property Move), the recorded reasons and who did it. Served by
// GET /api/assignments/history with includeActive=1.
import {
  getProfileDisplayName,
  getProfileDisplayDepartment,
  getProfileDisplayJobTitle,
} from "@workspace/report-rows/profile-display-utils";
import {
  STAY_MOVEMENT_LABELS,
  stayMovement,
  type StayMovement,
} from "@workspace/report-rows/stay-movement";

export interface StayHistoryFilters {
  /** A hotel's id, "all" for every hotel the user may see, or empty for the
   * session's hotel (what the rooms list uses in All Properties mode). */
  propertyId?: number | string | null;
  roomId?: number | string | null;
  buildingId?: number | string | null;
  profileId?: number | string | null;
  from?: string;
  to?: string;
  type?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface StayHistoryPage {
  data: any[];
  total: number;
}

export async function fetchStayHistory(
  f: StayHistoryFilters,
): Promise<StayHistoryPage> {
  const qs = new URLSearchParams();
  if (f.propertyId != null && f.propertyId !== "")
    qs.set("propertyId", String(f.propertyId));
  qs.set("includeActive", "1");
  qs.set("page", String(f.page ?? 1));
  qs.set("limit", String(f.limit ?? 50));
  const opt = (k: string, v: unknown) => {
    if (v != null && v !== "" && v !== "all") qs.set(k, String(v));
  };
  opt("roomId", f.roomId);
  opt("buildingId", f.buildingId);
  opt("profileId", f.profileId);
  opt("from", f.from);
  opt("to", f.to);
  opt("type", f.type);
  opt("search", f.search?.trim());
  const res = await fetch(`/api/assignments/history?${qs.toString()}`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to load room history");
  const json = await res.json();
  return {
    data: Array.isArray(json?.data) ? json.data : [],
    total: Number(json?.pagination?.total ?? 0),
  };
}

/** Every row matching the filters (for exports), page by page. */
export async function fetchAllStayHistory(
  f: StayHistoryFilters,
): Promise<any[]> {
  const limit = 1000;
  const out: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const { data, total } = await fetchStayHistory({ ...f, page, limit });
    out.push(...data);
    if (data.length < limit || out.length >= total) break;
  }
  return out;
}

const asProfile = (r: any) => ({
  firstName: r.profileFirstName,
  lastName: r.profileLastName,
  firstNameAr: r.profileFirstNameAr,
  lastNameAr: r.profileLastNameAr,
  thirdNameAr: r.profileThirdNameAr,
  fourthNameAr: r.profileFourthNameAr,
  department: r.profileDepartment,
  departmentAr: r.profileDepartmentAr,
  jobTitle: r.profileJobTitle,
  jobTitleAr: r.profileJobTitleAr,
});

const clean = (v: string) => (v && v !== "—" ? v : "");

/** Names in both languages; falls back to the profile number. */
export function stayNames(r: any): { en: string; ar: string } {
  const p = asProfile(r);
  const en =
    `${r.profileFirstName ?? ""} ${r.profileLastName ?? ""}`.trim() ||
    clean(getProfileDisplayName(p, false));
  const ar = clean(getProfileDisplayName(p, true));
  const fallback = `#${r.profileId}`;
  return { en: en || ar || fallback, ar: ar || en || fallback };
}

export function stayDepartment(r: any, ar: boolean): string {
  return clean(getProfileDisplayDepartment(asProfile(r), ar)) || "—";
}

export function stayJobTitle(r: any, ar: boolean): string {
  return clean(getProfileDisplayJobTitle(asProfile(r), ar)) || "—";
}

export function stayType(r: any): StayMovement {
  return (r.movementType as StayMovement) || stayMovement(r);
}

export function stayTypeLabel(r: any, ar: boolean): string {
  const l = STAY_MOVEMENT_LABELS[stayType(r)];
  return ar ? l.ar : l.en;
}

export const STAY_TYPE_STYLES: Record<StayMovement, string> = {
  ACTIVE:
    "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  ROOM_MOVE: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  PROPERTY_MOVE:
    "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  CHECKED_OUT:
    "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  CANCELLED: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  VACATION: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  OTHER: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
};

/** Who did it: moved by / checked out by / checked in by. */
export function stayDoneBy(r: any, ar: boolean): string {
  const parts: string[] = [];
  if (r.checkedInBy) parts.push(`${ar ? "سكّنه" : "In"}: ${r.checkedInBy}`);
  if (r.movedBy) parts.push(`${ar ? "نقله" : "Moved"}: ${r.movedBy}`);
  if (r.checkedOutBy) parts.push(`${ar ? "خرّجه" : "Out"}: ${r.checkedOutBy}`);
  if (!parts.length && r.policyApprovedBy)
    parts.push(`${ar ? "سجّل السبب" : "Reason by"}: ${r.policyApprovedBy}`);
  return parts.join(" · ") || "—";
}

export function stayReason(r: any, ar: boolean): string {
  return (ar ? r.reasonText : r.reasonTextEn || r.reasonText) || "—";
}

/** The end date of a stay (move or check-out). */
export function stayEnd(r: any): string | null {
  return r.checkOutDate || r.actualCheckOutDate || null;
}
