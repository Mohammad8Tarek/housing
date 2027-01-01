import { describe, it, expect } from "vitest";
import { buildHostingRequestUpdate } from "../update-query.js";

const base = {
  numberOfRooms: 1,
  familyMembersCount: 2,
  fromDate: "2026-12-20",
  toDate: "2026-12-23",
  consumedDays: 3,
};

describe("buildHostingRequestUpdate (PUT /hosting-requests/:id)", () => {
  it("keeps saved hotel, visit hotel, family members and remarks when the body leaves them out", () => {
    const { text, values } = buildHostingRequestUpdate(base, 4);
    expect(text).toMatch(/hotel_id = COALESCE\(\$6::int, hotel_id\)/);
    expect(text).toMatch(
      /visit_hotel_id = COALESCE\(\$7::int, visit_hotel_id\)/,
    );
    expect(text).toMatch(
      /family_members_included = COALESCE\(NULLIF\(\$8::text, ''\), family_members_included\)/,
    );
    expect(text).toMatch(
      /remarks = CASE WHEN \$9::text IS NULL THEN remarks ELSE NULLIF\(\$9::text, ''\) END/,
    );
    // Omitted fields go in as NULL, which the COALESCE/CASE turn into "keep".
    expect(text).toMatch(
      /assigned_room_id = COALESCE\(\$10::int, assigned_room_id\)/,
    );
    expect(values.slice(5, 10)).toEqual([null, null, null, null, null]);
    expect(values[10]).toBe(4);
  });

  it("writes the values the body does send, in parameter order", () => {
    const { values } = buildHostingRequestUpdate(
      {
        ...base,
        hotelId: 1,
        visitHotelId: 2,
        familyMembersIncluded: "Spouse",
        remarks: "",
        assignedRoomId: 30,
      },
      7,
    );
    expect(values).toEqual([
      1,
      2,
      "2026-12-20",
      "2026-12-23",
      3,
      1,
      2,
      "Spouse",
      "", // "" clears remarks (NULLIF), unlike an omitted value
      30,
      7,
    ]);
  });
});
