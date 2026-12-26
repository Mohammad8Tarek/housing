// The Room Assignment page can open with the person (and the bed) already
// picked. The link and the page that reads it share this, so they can't name
// the parameters differently.
export function roomAssignmentPath(pick: {
  profileId: number | string;
  roomId?: number | null;
  bed?: number | null;
}): string {
  const qs = new URLSearchParams({ profile: String(pick.profileId) });
  if (pick.roomId) qs.set("roomId", String(pick.roomId));
  if (pick.bed) qs.set("bed", String(pick.bed));
  return `/accommodation/room-assignment?${qs}`;
}

/** The profile row id a Room Assignment link was opened for, if any. */
export function profileIdFromLink(search: string): number | null {
  return Number(new URLSearchParams(search).get("profile")) || null;
}
