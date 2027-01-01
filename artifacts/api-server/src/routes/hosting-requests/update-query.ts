// The UPDATE behind PUT /api/hosting-requests/:id, kept free of DB imports so
// it can be unit-tested.
//
// The edit form used to send hotelId / visitHotelId / familyMembersIncluded as
// undefined whenever its dropdowns had not (yet) picked up the saved value,
// and the UPDATE wrote NULL over them. A field the body leaves out now keeps
// its saved value; remarks can still be cleared by sending "".

export interface HostingRequestEditFields {
  numberOfRooms: number;
  familyMembersCount: number;
  fromDate: string;
  toDate: string;
  consumedDays: number;
  hotelId?: number;
  visitHotelId?: number;
  familyMembersIncluded?: string;
  remarks?: string;
  assignedRoomId?: number;
}

export function buildHostingRequestUpdate(
  body: HostingRequestEditFields,
  requestId: number,
): { text: string; values: unknown[] } {
  return {
    text: `UPDATE public.hosting_requests
         SET
           number_of_rooms = $1,
           family_members_count = $2,
           from_date = $3,
           to_date = $4,
           consumed_days = $5,
           hotel_id = COALESCE($6::int, hotel_id),
           visit_hotel_id = COALESCE($7::int, visit_hotel_id),
           family_members_included = COALESCE(NULLIF($8::text, ''), family_members_included),
           remarks = CASE WHEN $9::text IS NULL THEN remarks ELSE NULLIF($9::text, '') END,
           assigned_room_id = COALESCE($10::int, assigned_room_id),
           updated_at = NOW()
         WHERE id = $11`,
    values: [
      body.numberOfRooms,
      body.familyMembersCount,
      body.fromDate,
      body.toDate,
      body.consumedDays,
      body.hotelId ?? null,
      body.visitHotelId ?? null,
      body.familyMembersIncluded ?? null,
      body.remarks ?? null,
      body.assignedRoomId ?? null,
      requestId,
    ],
  };
}
