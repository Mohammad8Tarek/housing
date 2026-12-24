/** A row of GET /api/bed-waiting-list. */
export interface WaitingListRow {
  id: number;
  propertyId: number;
  propertyName: string;
  profileId: number;
  profileCode: string;
  name: string;
  nameAr: string;
  gender: string | null;
  level: string | null;
  jobTitle: string | null;
  jobTitleAr: string | null;
  department: string | null;
  departmentAr: string | null;
  status: "WAITING" | "HOUSED" | "CANCELLED";
  notes: string;
  createdBy: string;
  createdAt: string;
  closedAt: string | null;
  closedBy: string | null;
  match: WaitingBedMatch | null;
  block: { ar: string; en: string } | null;
  housedRoom: string | null;
}

export interface WaitingBedMatch {
  roomId: number;
  roomNumber: string;
  buildingName: string | null;
  floorNumber: string | null;
  bedNumber: number | null;
  needsCleaning: boolean;
  singleOccupant: boolean;
}

export interface WaitingListResponse {
  data: WaitingListRow[];
  readyCount: number;
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

/** "Room 203, bed 2" in the screen's language. */
export function bedLabel(m: WaitingBedMatch, ar: boolean): string {
  const room = ar ? `غرفة ${m.roomNumber}` : `Room ${m.roomNumber}`;
  if (!m.bedNumber) return room;
  return ar ? `${room} سرير ${m.bedNumber}` : `${room}, bed ${m.bedNumber}`;
}

/** The server's message for a refused request, in the screen's language. */
export function requestError(e: any, ar: boolean): string {
  const body = e?.data;
  return (
    (ar ? body?.error : body?.errorEn || body?.error) ||
    e?.message ||
    (ar ? "حدث خطأ" : "Something went wrong")
  );
}
